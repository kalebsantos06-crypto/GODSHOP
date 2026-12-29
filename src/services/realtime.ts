import { QueryClient } from '@tanstack/react-query';
import { invalidateReadCache } from './smartCache';

let isConnected = false;
let pollTimeout: any = null;
let consecutiveFailures = 0;
let lastStatsSignature: string | null = null;
let isPollingInFlight = false;
let lastKnownHealthUrl = '';

const NORMAL_POLL_INTERVAL = 4000;
const MAX_BACKOFF_INTERVAL = 25000;
const TAB_ID = Math.random().toString(36).substring(2);

// BroadcastChannel for instant local cross-tab sync
const BC_NAME = 'godshop_realtime_broadcast';
let broadcastChannel: BroadcastChannel | null = null;

if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    broadcastChannel = new BroadcastChannel(BC_NAME);
  } catch {
    // BroadcastChannel not supported or blocked by sandboxing
  }
}

/**
 * Triggers a local broadcast event across all open tabs in the browser.
 */
export function broadcastLocalChange(table?: string) {
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage({
        type: 'LOCAL_DATA_CHANGED',
        table,
        senderId: TAB_ID,
        timestamp: Date.now()
      });
    } catch {
      // Ignored
    }
  }
}

function buildStatsSignature(stats: any): string {
  if (!stats || typeof stats !== 'object') return '';
  return JSON.stringify({
    u: stats.updated_at || '',
    s: Number(stats.sales || 0),
    ss: Number(stats.signed_sales || 0),
    ps: Number(stats.public_sales_signed || 0),
    psu: stats.public_sales_updated_at || '',
    c: Number(stats.clients || 0),
    i: Number(stats.iphones || 0),
    co: Number(stats.consoles || 0),
    su: Number(stats.suppliers || 0),
    p: Number(stats.prices || 0),
    pr: Number(stats.products || 0),
    pu: Number(stats.product_units || 0),
    pur: Number(stats.purchases || 0),
    f: Number(stats.fiscal_documents || 0),
    g: Number(stats.gifts || 0),
    gp: Number(stats.gift_purchases || 0),
    gd: Number(stats.gift_dispatches || 0),
    a: Number(stats.accessory_sales || 0),
    pp: Number(stats.product_photos || 0),
    cp: Number(stats.custom_payments || 0),
    ch: Number(stats.collection_history || 0),
    cs: Number(stats.collection_snapshots || 0),
    hs: Boolean(stats.has_settings)
  });
}

function invalidateAllAppQueries(queryClient: QueryClient) {
  invalidateReadCache();
  const keys = [
    'sales',
    'public_sales',
    'clients',
    'pendingRemote',
    'iphones',
    'consoles',
    'suppliers',
    'prices',
    'products',
    'product_units',
    'purchases',
    'fiscal_documents',
    'fiscal_configs',
    'gifts',
    'gift_purchases',
    'gift_dispatches',
    'accessory_sales',
    'product_photos',
    'notes',
    'systemUsers',
    'warranty_history',
    'collection_history',
    'collection_snapshots'
  ];
  for (const key of keys) {
    queryClient.invalidateQueries({ queryKey: [key] });
  }
}

function emitRealtimeStatus(connected: boolean, extra: Record<string, any> = {}) {
  const changed = isConnected !== connected;
  isConnected = connected;
  if (typeof window !== 'undefined' && (changed || extra.forceEmit)) {
    window.dispatchEvent(
      new CustomEvent('supabase_realtime_status', {
        detail: {
          connected,
          engine: 'cloudflare-d1',
          timestamp: Date.now(),
          ...extra
        }
      })
    );
  }
}

/**
 * Initializes real-time synchronization backed by Cloudflare Pages Functions + D1 SQLite (`godshop-db`)
 * and BroadcastChannel for instant local cross-tab updates.
 */
export function initRealtimeSync(queryClient: QueryClient) {
  if (typeof window === 'undefined') return () => {};

  let destroyed = false;

  // Listen to BroadcastChannel for multi-tab sync
  if (broadcastChannel) {
    broadcastChannel.onmessage = (event) => {
      if (event.data && event.data.type === 'LOCAL_DATA_CHANGED' && event.data.senderId !== TAB_ID) {
        if (event.data.table) {
          invalidateReadCache(event.data.table);
          queryClient.invalidateQueries({ queryKey: [event.data.table] });
        } else {
          invalidateAllAppQueries(queryClient);
        }
      }
    };
  }

  const scheduleNextPoll = (delayMs?: number) => {
    if (destroyed) return;
    if (pollTimeout) clearTimeout(pollTimeout);
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    const computedDelay =
      delayMs ??
      (consecutiveFailures === 0
        ? NORMAL_POLL_INTERVAL
        : Math.min(NORMAL_POLL_INTERVAL * Math.pow(1.75, consecutiveFailures), MAX_BACKOFF_INTERVAL));
    pollTimeout = setTimeout(() => {
      runCloudSyncPoll(false);
    }, computedDelay);
  };

  const runCloudSyncPoll = async (forcePullOnFirstOrChange = false) => {
    if (destroyed || isPollingInFlight) return;
    if (!forcePullOnFirstOrChange && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      consecutiveFailures++;
      emitRealtimeStatus(false, { reason: 'offline' });
      scheduleNextPoll();
      return;
    }

    isPollingInFlight = true;
    try {
      const [{ db, getCloudApiUrl, getCloudTargetBases, markCloudApiStatus }, { replaySyncQueue, getPendingQueueLength }] = await Promise.all([
        import('./db'),
        import('./syncQueue'),
      ]);

      // Flush pending local mutations before pulling so this device doesn't pull stale state over queued writes
      if (getPendingQueueLength() > 0) {
        await replaySyncQueue(true).catch(() => {});
      }

      const bases = getCloudTargetBases();
      const currentBase = getCloudApiUrl('');
      if (lastKnownHealthUrl && lastKnownHealthUrl !== currentBase) {
        lastStatsSignature = null;
      }
      lastKnownHealthUrl = currentBase;

      const fetchBaseStats = async (base: string) => {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const tId = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
        try {
          const res = await fetch(`${base}/api/cloud-db/stats`, {
            method: 'GET',
            cache: 'no-store',
            ...(ctrl ? { signal: ctrl.signal } : {}),
          });
          const ct = res.headers.get('content-type') || '';
          if (!res.ok || !ct.includes('application/json')) return null;
          const json = await res.json();
          return json?.stats || null;
        } catch {
          return null;
        } finally {
          if (tId) clearTimeout(tId);
        }
      };

      const statsResults = await Promise.all(bases.map((b) => fetchBaseStats(b)));
      const validStats = statsResults.filter(Boolean);

      if (validStats.length === 0) {
        consecutiveFailures++;
        markCloudApiStatus(false);
        emitRealtimeStatus(false, { reason: 'unreachable' });
        return;
      }

      consecutiveFailures = 0;
      markCloudApiStatus(true);
      const primaryStats = validStats[0];
      emitRealtimeStatus(true, { url: currentBase, updatedAt: primaryStats.updated_at, forceEmit: lastStatsSignature === null });

      const nextSignature = statsResults.map((s) => (s ? buildStatsSignature(s) : 'offline')).join('||');
      const isInitialPoll = lastStatsSignature === null;
      const remoteChanged = !isInitialPoll && nextSignature !== lastStatsSignature;
      lastStatsSignature = nextSignature;

      if (isInitialPoll || remoteChanged || forcePullOnFirstOrChange) {
        const pullRes = await db.pullFromCloud(true);
        if (pullRes?.success && pullRes.hasChanged && !destroyed) {
          invalidateAllAppQueries(queryClient);
          broadcastLocalChange();
          window.dispatchEvent(
            new CustomEvent('supabase_realtime_change', {
              detail: { table: 'all', eventType: 'SYNC', source: 'cloudflare-d1', stats: primaryStats }
            })
          );
          window.dispatchEvent(
            new CustomEvent('cloud_sync_completed', {
              detail: { timestamp: Date.now(), hasChanged: true, source: 'realtime-poll' }
            })
          );
        }
      }
    } catch (err: any) {
      consecutiveFailures++;
      emitRealtimeStatus(false, { error: err?.message || 'network_error' });
    } finally {
      isPollingInFlight = false;
      scheduleNextPoll();
    }
  };

  const handleImmediateWake = () => {
    consecutiveFailures = 0;
    if (pollTimeout) clearTimeout(pollTimeout);
    runCloudSyncPoll(false);
  };

  const handleVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      if (pollTimeout) clearTimeout(pollTimeout);
      pollTimeout = null;
    } else if (document.visibilityState === 'visible') {
      handleImmediateWake();
    }
  };

  const handleConfigUpdated = () => {
    lastStatsSignature = null;
    consecutiveFailures = 0;
    if (pollTimeout) clearTimeout(pollTimeout);
    runCloudSyncPoll(true);
  };

  const handleCloudSyncCompleted = async () => {
    try {
      const { getCloudApiUrl, getCloudTargetBases } = await import('./db');
      const bases = getCloudTargetBases();
      const statsResults = await Promise.all(
        bases.map(async (base) => {
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const tId = ctrl ? setTimeout(() => ctrl.abort(), 3500) : null;
          try {
            const res = await fetch(`${base}/api/cloud-db/stats`, {
              method: 'GET',
              cache: 'no-store',
              ...(ctrl ? { signal: ctrl.signal } : {}),
            });
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.includes('application/json')) {
              const json = await res.json();
              return json?.stats || null;
            }
          } catch {}
          finally {
            if (tId) clearTimeout(tId);
          }
          return null;
        })
      );
      if (statsResults.some(Boolean)) {
        lastStatsSignature = statsResults.map((s) => (s ? buildStatsSignature(s) : 'offline')).join('||');
        emitRealtimeStatus(true, { url: getCloudApiUrl('') });
      }
    } catch {
      // Ignored
    }
  };

  const handleManualSyncRequest = () => {
    handleImmediateWake();
  };

  // Start initial D1 real-time connection check & sync immediately
  runCloudSyncPoll(true);

  window.addEventListener('online', handleImmediateWake);
  window.addEventListener('focus', handleImmediateWake);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('cloud_config_updated', handleConfigUpdated);
  window.addEventListener('cloud_sync_completed', handleCloudSyncCompleted);
  window.addEventListener('godshop_trigger_realtime_sync', handleManualSyncRequest);

  return () => {
    destroyed = true;
    if (pollTimeout) clearTimeout(pollTimeout);
    window.removeEventListener('online', handleImmediateWake);
    window.removeEventListener('focus', handleImmediateWake);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('cloud_config_updated', handleConfigUpdated);
    window.removeEventListener('cloud_sync_completed', handleCloudSyncCompleted);
    window.removeEventListener('godshop_trigger_realtime_sync', handleManualSyncRequest);
  };
}

/**
 * Triggers an immediate Cloudflare D1 real-time poll from anywhere in the app.
 */
export function triggerRealtimeSyncNow() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('godshop_trigger_realtime_sync'));
  }
}

/**
 * Get current real-time connection status
 */
export function getRealtimeStatus(): boolean {
  return isConnected;
}
