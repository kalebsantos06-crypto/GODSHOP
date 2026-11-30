import { QueryClient } from '@tanstack/react-query';

let isConnected = false;
let pollTimeout: any = null;
let consecutiveFailures = 0;
let lastStatsSignature: string | null = null;
let isPollingInFlight = false;
let lastKnownHealthUrl = '';

const NORMAL_POLL_INTERVAL = 4500;
const MAX_BACKOFF_INTERVAL = 30000;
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
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      consecutiveFailures++;
      emitRealtimeStatus(false, { reason: 'offline' });
      scheduleNextPoll();
      return;
    }

    isPollingInFlight = true;
    try {
      const { db, getCloudApiUrl, markCloudApiStatus } = await import('./db');
      const statsUrl = getCloudApiUrl('/api/cloud-db/stats');
      const currentBase = getCloudApiUrl('');
      if (lastKnownHealthUrl && lastKnownHealthUrl !== currentBase) {
        lastStatsSignature = null;
      }
      lastKnownHealthUrl = currentBase;

      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tId = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;

      const res = await fetch(statsUrl, {
        method: 'GET',
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (tId) clearTimeout(tId);

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        consecutiveFailures++;
        markCloudApiStatus(false);
        emitRealtimeStatus(false, { status: res.status });
        return;
      }

      const json = await res.json();
      const stats = json?.stats;
      if (!stats) {
        consecutiveFailures++;
        emitRealtimeStatus(false, { reason: 'invalid_stats' });
        return;
      }

      consecutiveFailures = 0;
      markCloudApiStatus(true);
      emitRealtimeStatus(true, { url: currentBase, updatedAt: stats.updated_at, forceEmit: lastStatsSignature === null });

      const nextSignature = buildStatsSignature(stats);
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
              detail: { table: 'all', eventType: 'SYNC', source: 'cloudflare-d1', stats }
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
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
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
      const { getCloudApiUrl } = await import('./db');
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tId = ctrl ? setTimeout(() => ctrl.abort(), 3500) : null;
      const res = await fetch(getCloudApiUrl('/api/cloud-db/stats'), {
        method: 'GET',
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (tId) clearTimeout(tId);
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json();
        if (json?.stats) {
          lastStatsSignature = buildStatsSignature(json.stats);
          emitRealtimeStatus(true, { url: getCloudApiUrl('') });
        }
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
