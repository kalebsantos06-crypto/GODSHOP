import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { QueryClient } from '@tanstack/react-query';

let realtimeChannel: ReturnType<typeof supabase.channel> | null = null;
let isConnected = false;
let reconnectTimeout: any = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 10;
const INITIAL_RECONNECT_DELAY = 3000;

const TAB_ID = Math.random().toString(36).substring(2);

// BroadcastChannel for instant local cross-tab sync
const BC_NAME = 'godshop_realtime_broadcast';
let broadcastChannel: BroadcastChannel | null = null;

if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    broadcastChannel = new BroadcastChannel(BC_NAME);
  } catch (e) {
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
    } catch (e) {
      // Ignored
    }
  }
}

/**
 * Update local storage cache from incoming Supabase real-time record
 */
function normalizeRealtimeFreq(val: any): 'Semanal' | 'Quinzenal' | 'Mensal' | null {
  if (!val || typeof val !== 'string') return null;
  const lower = val.trim().toLowerCase();
  if (lower.startsWith('seman')) return 'Semanal';
  if (lower.startsWith('quinzen')) return 'Quinzenal';
  if (lower.startsWith('mens')) return 'Mensal';
  return null;
}

function mergeSaleRecordPreservingFrequency(existing: any, incoming: any): any {
  const existingTime = existing ? new Date(existing.updated_at || existing.created_at || 0).getTime() : 0;
  const incomingTime = incoming ? new Date(incoming.updated_at || incoming.created_at || 0).getTime() : 0;
  const merged = existing && existingTime > incomingTime
    ? { ...(incoming || {}), ...(existing || {}) }
    : { ...(existing || {}), ...(incoming || {}) };
  const id = merged.id;
  const exFreq = normalizeRealtimeFreq(existing?.installment_frequency);
  const incFreq = normalizeRealtimeFreq(incoming?.installment_frequency);
  let storedFreq: 'Semanal' | 'Quinzenal' | 'Mensal' | null = null;
  let explicitMensal = false;
  let storedInstCount = 0;
  let explicitSingleInst = false;
  try {
    if (id) {
      storedFreq = normalizeRealtimeFreq(localStorage.getItem(`inst_freq_${id}`));
      explicitMensal = localStorage.getItem(`inst_freq_explicit_${id}`) === 'Mensal';
      storedInstCount = Math.round(Number(localStorage.getItem(`inst_count_${id}`) || 0));
      explicitSingleInst = localStorage.getItem(`inst_count_explicit_${id}`) === '1';
    }
  } catch (e) {}

  if (!explicitMensal) {
    if (exFreq === 'Semanal' || exFreq === 'Quinzenal') {
      if (!incFreq || incFreq === 'Mensal') {
        merged.installment_frequency = exFreq;
      }
    } else if (storedFreq === 'Semanal' || storedFreq === 'Quinzenal') {
      if (!incFreq || incFreq === 'Mensal') {
        merged.installment_frequency = storedFreq;
      }
    }
  }

  const exInst = Math.round(Number(existing?.installments || 0));
  const incInst = Math.round(Number(incoming?.installments || 0));
  if (!explicitSingleInst) {
    if (incInst > 1) {
      merged.installments = incInst;
    } else if (exInst > 1) {
      merged.installments = exInst;
    } else if (storedInstCount > 1) {
      merged.installments = storedInstCount;
    }
  }

  if (!merged.first_installment_date && existing?.first_installment_date) {
    merged.first_installment_date = existing.first_installment_date;
  }
  return merged;
}

function updateLocalFallbackCache(table: string, eventType: string, newRecord: any, oldRecord: any) {
  try {
    const key = `db_fallback_${table}`;
    const raw = localStorage.getItem(key);
    let items: any[] = raw ? JSON.parse(raw) : [];

    if (eventType === 'INSERT') {
      if (newRecord && newRecord.id) {
        const index = items.findIndex((i: any) => i.id === newRecord.id);
        if (index >= 0) {
          items[index] = table === 'sales'
            ? mergeSaleRecordPreservingFrequency(items[index], newRecord)
            : { ...items[index], ...newRecord };
        } else {
          items.unshift(table === 'sales' ? mergeSaleRecordPreservingFrequency(null, newRecord) : newRecord);
        }
      }
    } else if (eventType === 'UPDATE') {
      if (newRecord && newRecord.id) {
        const index = items.findIndex((i: any) => i.id === newRecord.id);
        if (index >= 0) {
          items[index] = table === 'sales'
            ? mergeSaleRecordPreservingFrequency(items[index], newRecord)
            : { ...items[index], ...newRecord };
        } else {
          items.unshift(table === 'sales' ? mergeSaleRecordPreservingFrequency(null, newRecord) : newRecord);
        }
      }
    } else if (eventType === 'DELETE') {
      const targetId = oldRecord?.id || newRecord?.id;
      if (targetId) {
        items = items.filter((i: any) => i.id !== targetId);
      }
    }

    localStorage.setItem(key, JSON.stringify(items));
  } catch (err) {
    // Silenced
  }
}

/**
 * Initializes Supabase Real-time postgres_changes subscription with automatic resilient reconnection.
 */
export function initRealtimeSync(queryClient: QueryClient) {
  if (typeof window === 'undefined') return () => {};

  // Listen to BroadcastChannel for multi-tab sync
  if (broadcastChannel) {
    broadcastChannel.onmessage = (event) => {
      // Only process broadcast events from DIFFERENT tabs to avoid self-triggering invalidation loops
      if (event.data && event.data.type === 'LOCAL_DATA_CHANGED' && event.data.senderId !== TAB_ID) {
        if (event.data.table) {
          queryClient.invalidateQueries({ queryKey: [event.data.table] });
        } else {
          queryClient.invalidateQueries();
        }
      }
    };
  }

  // If Supabase is not configured, multi-tab sync via BroadcastChannel is active
  if (!isSupabaseConfigured()) {
    return () => {};
  }

  const connectChannel = () => {
    if (!isSupabaseConfigured()) return;

    if (realtimeChannel) {
      try {
        supabase.removeChannel(realtimeChannel);
      } catch (e) {}
      realtimeChannel = null;
    }

    realtimeChannel = supabase
      .channel('godshop_realtime_sync_all')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public' },
        (payload) => {
          const table = payload.table;
          const eventType = payload.eventType;
          const newRecord = payload.new;
          const oldRecord = payload.old;

          // Update local fallback cache immediately
          updateLocalFallbackCache(table, eventType, newRecord, oldRecord);

          // Targeted cache invalidation based on table
          switch (table) {
            case 'sales':
            case 'public_sales':
              queryClient.invalidateQueries({ queryKey: ['sales'] });
              queryClient.invalidateQueries({ queryKey: ['public_sales'] });
              break;

            case 'clients':
            case 'public_clients':
              queryClient.invalidateQueries({ queryKey: ['clients'] });
              queryClient.invalidateQueries({ queryKey: ['pendingRemote'] });
              break;

            case 'iphones':
              queryClient.invalidateQueries({ queryKey: ['iphones'] });
              break;

            case 'consoles':
              queryClient.invalidateQueries({ queryKey: ['consoles'] });
              break;

            case 'suppliers':
              queryClient.invalidateQueries({ queryKey: ['suppliers'] });
              break;

            case 'prices':
              queryClient.invalidateQueries({ queryKey: ['prices'] });
              break;

            case 'users':
            case 'public_users':
              queryClient.invalidateQueries({ queryKey: ['systemUsers'] });
              break;

            default:
              queryClient.invalidateQueries({ queryKey: [table] });
              break;
          }

          // Broadcast to other local browser tabs
          broadcastLocalChange(table);

          // Notify app components
          window.dispatchEvent(
            new CustomEvent('supabase_realtime_change', {
              detail: { table, eventType, newRecord, oldRecord }
            })
          );
        }
      )
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') {
          isConnected = true;
          reconnectAttempts = 0;
          window.dispatchEvent(
            new CustomEvent('supabase_realtime_status', { detail: { connected: true } })
          );
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          isConnected = false;
          window.dispatchEvent(
            new CustomEvent('supabase_realtime_status', { detail: { connected: false, error: err } })
          );

          // Automatic resilient reconnect with backoff
          if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS && isSupabaseConfigured() && navigator.onLine) {
            const delay = Math.min(INITIAL_RECONNECT_DELAY * Math.pow(1.5, reconnectAttempts), 30000);
            reconnectAttempts++;
            if (reconnectTimeout) clearTimeout(reconnectTimeout);
            reconnectTimeout = setTimeout(() => {
              connectChannel();
            }, delay);
          }
        }
      });
  };

  connectChannel();

  // Handle reconnect only when coming back online or recovering a disconnected socket
  let lastReconnectRefresh = Date.now();
  const handleOnline = () => {
    const now = Date.now();
    if (now - lastReconnectRefresh > 15000) {
      lastReconnectRefresh = now;
      queryClient.invalidateQueries();
    }
    if (!isConnected && isSupabaseConfigured()) {
      reconnectAttempts = 0;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      connectChannel();
    }
  };

  const handleFocus = () => {
    if (!isConnected && isSupabaseConfigured() && navigator.onLine) {
      const now = Date.now();
      if (now - lastReconnectRefresh > 30000) {
        lastReconnectRefresh = now;
        reconnectAttempts = 0;
        if (reconnectTimeout) clearTimeout(reconnectTimeout);
        connectChannel();
      }
    }
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('focus', handleFocus);

  return () => {
    if (reconnectTimeout) clearTimeout(reconnectTimeout);
    if (realtimeChannel) {
      try {
        supabase.removeChannel(realtimeChannel);
      } catch (e) {}
      realtimeChannel = null;
    }
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('focus', handleFocus);
  };
}

/**
 * Get current real-time connection status
 */
export function getRealtimeStatus(): boolean {
  return isConnected;
}

