import { broadcastLocalChange } from './realtime';
import { getCachedLocalJson, primeCachedLocalJson } from './smartCache';

export interface QueueItem {
  id: string;
  table: string;
  action: 'upsert' | 'update' | 'delete';
  payload: any;
  timestamp: string;
  attempts: number;
  lastAttemptTs?: number;
  error?: string;
}

export interface SyncConflictLog {
  id: string;
  table: string;
  recordId: string;
  timestamp: string;
  type: 'financial_merge' | 'stock_status' | 'timestamp_override';
  description: string;
  details: any;
}

const STORAGE_KEY = 'godshop_offline_sync_queue';
const CONFLICT_KEY = 'godshop_sync_conflicts';
const DB_NAME = 'godshop_offline_db';
const STORE_NAME = 'sync_queue';
const CONFLICT_STORE = 'sync_conflicts';

let isProcessing = false;
let dbInstance: IDBDatabase | null = null;

/**
 * Initializes IndexedDB storage instance
 */
function getIDB(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (dbInstance) return Promise.resolve(dbInstance);

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 2);
      request.onupgradeneeded = (event: any) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(CONFLICT_STORE)) {
          db.createObjectStore(CONFLICT_STORE, { keyPath: 'id' });
        }
      };
      request.onsuccess = (event: any) => {
        dbInstance = event.target.result;
        resolve(dbInstance);
      };
      request.onerror = () => {
        resolve(null);
      };
    } catch (e) {
      resolve(null);
    }
  });
}

/**
 * Reads queue synchronously from localStorage (fallback / cache)
 */
function getLocalStorageQueue(): QueueItem[] {
  if (typeof window === 'undefined') return [];
  try {
    return getCachedLocalJson<QueueItem[]>(STORAGE_KEY, []);
  } catch (e) {
    return [];
  }
}

/**
 * Saves queue to localStorage (synchronous fallback)
 */
function saveLocalStorageQueue(queue: QueueItem[]) {
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify(queue);
    localStorage.setItem(STORAGE_KEY, serialized);
    primeCachedLocalJson(STORAGE_KEY, serialized, queue);
  } catch (e) {}
}

/**
 * Persists full queue state to both IndexedDB and LocalStorage
 */
async function persistQueue(queue: QueueItem[]) {
  saveLocalStorageQueue(queue);
  const db = await getIDB();
  if (db) {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      await new Promise<void>((res) => {
        const clearReq = store.clear();
        clearReq.onsuccess = () => {
          if (queue.length === 0) {
            res();
            return;
          }
          let completed = 0;
          queue.forEach((item) => {
            const addReq = store.put(item);
            addReq.onsuccess = () => {
              completed++;
              if (completed === queue.length) res();
            };
            addReq.onerror = () => {
              completed++;
              if (completed === queue.length) res();
            };
          });
        };
        clearReq.onerror = () => res();
      });
    } catch (e) {}
  }
}

/**
 * Loads pending queue items (IndexedDB preferred, LocalStorage fallback)
 */
export async function loadPendingQueue(): Promise<QueueItem[]> {
  const db = await getIDB();
  if (db) {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const items = await new Promise<QueueItem[]>((resolve) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
      if (items && items.length > 0) {
        saveLocalStorageQueue(items);
        return items;
      }
    } catch (e) {}
  }
  return getLocalStorageQueue();
}

/**
 * Logs data conflict for auditability and recovery
 */
export async function logSyncConflict(
  table: string,
  recordId: string,
  type: 'financial_merge' | 'stock_status' | 'timestamp_override',
  description: string,
  details: any
) {
  const conflictLog: SyncConflictLog = {
    id: `cnf_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    table,
    recordId,
    timestamp: new Date().toISOString(),
    type,
    description,
    details,
  };

  try {
    if (typeof window !== 'undefined') {
      const existing: SyncConflictLog[] = JSON.parse(localStorage.getItem(CONFLICT_KEY) || '[]');
      existing.unshift(conflictLog);
      localStorage.setItem(CONFLICT_KEY, JSON.stringify(existing.slice(0, 100)));
    }
  } catch (e) {}

  const db = await getIDB();
  if (db) {
    try {
      const tx = db.transaction(CONFLICT_STORE, 'readwrite');
      tx.objectStore(CONFLICT_STORE).put(conflictLog);
    } catch (e) {}
  }
}

/**
 * Intelligently merges financial sale data to prevent overwriting paid installments or custom payments
 */
export function mergeFinancialSaleData(existing: any, incoming: any): any {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const merged = { ...existing, ...incoming };

  try {
    const exTime = new Date(existing.updated_at || existing.created_at || 0).getTime() || 0;
    const incTime = new Date(incoming.updated_at || incoming.created_at || 0).getTime() || 0;
    const isIncomingNewer = incTime > exTime + 500;
    const isExistingNewer = exTime > incTime + 500;

    // 1. Merge custom_payments dictionary (installment_number -> payment_data/amount)
    const exCust = typeof existing.custom_payments === 'string'
      ? JSON.parse(existing.custom_payments || '{}')
      : (existing.custom_payments || {});

    const incCust = typeof incoming.custom_payments === 'string'
      ? JSON.parse(incoming.custom_payments || '{}')
      : (incoming.custom_payments || {});

    const mergedCust: Record<string, any> = {};
    const allKeys = Array.from(new Set([...Object.keys(exCust), ...Object.keys(incCust)]));
    let paidCount = 0;

    for (const key of allKeys) {
      const hasEx = Object.prototype.hasOwnProperty.call(exCust, key);
      const hasInc = Object.prototype.hasOwnProperty.call(incCust, key);
      const exVal = Number(exCust[key] || 0);
      const incVal = Number(incCust[key] || 0);

      let chosen: number;
      if (isIncomingNewer) {
        chosen = hasInc ? incVal : exVal;
      } else if (isExistingNewer) {
        chosen = hasEx ? exVal : incVal;
      } else {
        chosen = incVal > 0 ? incVal : (exVal > 0 ? exVal : (hasInc ? incVal : exVal));
      }
      mergedCust[key] = chosen;
      if (chosen > 0) paidCount++;
    }

    if (Object.keys(mergedCust).length > 0 || existing.custom_payments !== undefined || incoming.custom_payments !== undefined) {
      merged.custom_payments = JSON.stringify(mergedCust);
    }

    // 2. Respect newer timestamp (including payment reverts) while guarding concurrent writes
    const exPaid = Number(existing.installments_paid) || 0;
    const incPaid = Number(incoming.installments_paid) || 0;
    const maxPaid = isIncomingNewer
      ? (incoming.installments_paid !== undefined ? incPaid : paidCount)
      : isExistingNewer
      ? (existing.installments_paid !== undefined ? exPaid : paidCount)
      : Math.max(exPaid, incPaid, paidCount);
    merged.installments_paid = maxPaid;

    // 3. Preserve client signature and signed metadata
    const exSig = existing.signature_data;
    const incSig = incoming.signature_data;
    if (exSig && !incSig) {
      merged.signature_data = exSig;
      merged.signed_at = existing.signed_at;
      merged.signed_ip = existing.signed_ip;
    } else if (incSig && !exSig) {
      merged.signature_data = incSig;
      merged.signed_at = incoming.signed_at;
      merged.signed_ip = incoming.signed_ip;
    }

    // 4. Preserve Semanal/Quinzenal installment frequency and first_installment_date
    const exFreq = String(existing.installment_frequency || '').trim();
    const incFreq = String(incoming.installment_frequency || '').trim();
    const isExSpecial = exFreq === 'Semanal' || exFreq === 'Quinzenal';
    const isIncSpecial = incFreq === 'Semanal' || incFreq === 'Quinzenal';
    if (isExSpecial && (!incFreq || incFreq === 'Mensal')) {
      let explicitMensal = false;
      try {
        explicitMensal = typeof window !== 'undefined' && Boolean(merged.id) && localStorage.getItem(`inst_freq_explicit_${merged.id}`) === 'Mensal';
      } catch (e) {}
      if (!explicitMensal) {
        merged.installment_frequency = exFreq;
      }
    } else if (isIncSpecial) {
      merged.installment_frequency = incFreq;
    }
    if (!merged.first_installment_date && existing.first_installment_date) {
      merged.first_installment_date = existing.first_installment_date;
    }

    // 6. Preserve installments > 1 against stale 1 fallback unless explicitly set to 1
    const exInst = Math.round(Number(existing.installments || 0));
    const incInst = Math.round(Number(incoming.installments || 0));
    if (exInst > 1 && incInst <= 1) {
      let explicitSingle = false;
      try {
        explicitSingle = typeof window !== 'undefined' && Boolean(merged.id) && localStorage.getItem(`inst_count_explicit_${merged.id}`) === '1';
      } catch (e) {}
      if (!explicitSingle) {
        merged.installments = exInst;
      }
    } else if (incInst > 1) {
      merged.installments = incInst;
    }

    // 7. Preserve Promissory Note configuration and formalization history/snapshot
    if (!merged.promissory_config && existing.promissory_config) {
      merged.promissory_config = existing.promissory_config;
    }
    const exVer = Number(existing.document_version || 1);
    const incVer = Number(incoming.document_version || 1);
    merged.document_version = Math.max(exVer, incVer);

    if (exVer > incVer && existing.formalization_snapshot) {
      merged.formalization_snapshot = existing.formalization_snapshot;
    } else if (!merged.formalization_snapshot && existing.formalization_snapshot) {
      merged.formalization_snapshot = existing.formalization_snapshot;
    }

    const exHist = Array.isArray(existing.formalization_history) ? existing.formalization_history : [];
    const incHist = Array.isArray(incoming.formalization_history) ? incoming.formalization_history : [];
    if (exHist.length > 0 || incHist.length > 0) {
      const byId = new Map<string, any>();
      for (const h of [...exHist, ...incHist]) {
        if (h?.formalizationId) byId.set(h.formalizationId, h);
      }
      merged.formalization_history = Array.from(byId.values()).sort(
        (a, b) => Number(a.version || 0) - Number(b.version || 0)
      );
    }

    if (exPaid > 0 || incPaid > 0 || paidCount > 0) {
      logSyncConflict('sales', merged.id || incoming.id, 'financial_merge', 'Financial sale payments combined atomically', {
        exPaid,
        incPaid,
        maxPaid,
        paidCount,
      });
    }
  } catch (e) {
    console.warn('[SyncQueue] Financial sale merge warning:', e);
  }

  return merged;
}

/**
 * Enqueues an offline mutation operation with deduplication and idempotency
 */
export function enqueueOfflineOperation(
  table: string,
  action: 'upsert' | 'update' | 'delete',
  payload: any
): QueueItem {
  const currentQueue = getLocalStorageQueue();
  const id = payload?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `queue_${Date.now()}_${Math.random()}`);
  
  const nowIso = new Date().toISOString();
  const itemPayload = {
    ...payload,
    id,
    updated_at: payload?.updated_at || nowIso,
  };

  // Deduplication: remove previous pending item for same table and record ID
  const filtered = currentQueue.filter(q => !(q.table === table && q.payload?.id === id));
  
  const newItem: QueueItem = {
    id: `opt_${id}`,
    table,
    action,
    payload: itemPayload,
    timestamp: nowIso,
    attempts: 0,
  };

  filtered.push(newItem);
  persistQueue(filtered).catch(() => {});

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('godshop_sync_queue_updated', { detail: { queueLength: filtered.length } }));
  }

  return newItem;
}

/**
 * Removes any pending queued operations for a specific table + record ID
 */
export function removeOfflineOperationsForRecord(table: string, recordId: string): void {
  if (!recordId) return;
  const currentQueue = getLocalStorageQueue();
  const filtered = currentQueue.filter(q => !(q.table === table && q.payload?.id === recordId));
  if (filtered.length !== currentQueue.length) {
    persistQueue(filtered).catch(() => {});
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('godshop_sync_queue_updated', { detail: { queueLength: filtered.length } }));
    }
  }
}

function isRecordDeletedLocally(table: string, recordId?: string): boolean {
  if (!recordId || typeof localStorage === 'undefined') return false;
  try {
    const ids = getCachedLocalJson<string[]>(`db_deleted_${table}`, []);
    return Array.isArray(ids) && ids.includes(recordId);
  } catch {
    return false;
  }
}

function getLocalFallbackRecord(table: string, recordId?: string): any | null {
  if (!recordId || typeof localStorage === 'undefined') return null;
  try {
    const rows = getCachedLocalJson<any[]>(`db_fallback_${table}`, []);
    if (!Array.isArray(rows)) return null;
    return rows.find((r: any) => r && r.id === recordId) || null;
  } catch {
    return null;
  }
}

const PRODUCTION_CLOUD_URL = 'https://godshop.pages.dev';

function getCloudSyncApiBases(): string[] {
  if (typeof window === 'undefined') return [PRODUCTION_CLOUD_URL];
  const bases: string[] = [];
  const addBase = (u: string) => {
    const clean = String(u || '').trim().replace(/\/+$/, '');
    if (clean && !bases.includes(clean)) bases.push(clean);
  };

  try {
    const origin = window.location.origin || '';
    const customServer = localStorage.getItem('custom_cloud_server_url');
    if (
      customServer &&
      customServer.startsWith('http') &&
      !(origin.startsWith('https://') && customServer.startsWith('http://'))
    ) {
      addBase(customServer);
      return bases;
    }

    const isCapacitorNative =
      Boolean((window as any).Capacitor?.isNativePlatform?.()) ||
      origin.startsWith('capacitor:') ||
      origin.startsWith('file:') ||
      ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
        !window.location.port);
    const isHttpWebOrigin = !isCapacitorNative && Boolean(origin) && origin.startsWith('http');

    if (isHttpWebOrigin) {
      addBase(origin);
      if (!origin.includes('godshop.pages.dev')) {
        addBase(PRODUCTION_CLOUD_URL);
      }
      return bases;
    }

    const customDomain = localStorage.getItem('custom_app_domain');
    if (customDomain && customDomain.startsWith('http')) {
      addBase(customDomain);
    }
  } catch {}

  addBase(PRODUCTION_CLOUD_URL);
  return bases;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 12000): Promise<Response> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...init,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Returns current pending queue length
 */
export function getPendingQueueLength(): number {
  return getLocalStorageQueue().length;
}

/**
 * Replays queued offline operations against Cloud DB / Cloudflare D1 endpoints with idempotency and retry backoff
 */
export async function replaySyncQueue(force = false): Promise<{ processed: number; remaining: number }> {
  if (isProcessing) return { processed: 0, remaining: getLocalStorageQueue().length };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { processed: 0, remaining: getLocalStorageQueue().length };
  }

  const queue = await loadPendingQueue();
  if (queue.length === 0) return { processed: 0, remaining: 0 };

  const bases = getCloudSyncApiBases();
  isProcessing = true;
  let processedCount = 0;
  const remainingQueue: QueueItem[] = [];
  const nowTs = Date.now();

  try {
    for (const item of queue) {
      // Jittered exponential backoff unless forced (e.g. online/wakeup trigger)
      if (!force && item.attempts > 0 && item.lastAttemptTs) {
        const baseWait = Math.min(2000 * Math.pow(1.5, item.attempts), 30000);
        const jitter = Math.floor(Math.random() * 400);
        if (nowTs - item.lastAttemptTs < baseWait + jitter) {
          remainingQueue.push(item);
          continue;
        }
      }

      try {
        item.lastAttemptTs = nowTs;
        const recordId = item.payload?.id;

        if (item.action === 'upsert' || item.action === 'update') {
          if (recordId && isRecordDeletedLocally(item.table, recordId)) {
            processedCount++;
            continue;
          }

          let payloadToSync = { ...(item.payload || {}) };
          if (recordId) {
            const localRecord = getLocalFallbackRecord(item.table, recordId);
            if (localRecord) {
              payloadToSync = item.table === 'sales'
                ? mergeFinancialSaleData(localRecord, payloadToSync)
                : { ...localRecord, ...payloadToSync };
            }
          }
          if (!payloadToSync.updated_at) {
            payloadToSync.updated_at = item.timestamp || new Date().toISOString();
          }

          const isUpdateOnly = item.action === 'update' && recordId && Object.keys(payloadToSync).length <= 4;
          let syncedAtLeastOne = false;
          let lastErrorMsg = '';

          const results = await Promise.all(
            bases.map(async (base) => {
              try {
                const endpoint = isUpdateOnly
                  ? `${base}/api/cloud-db/${encodeURIComponent(item.table)}/${encodeURIComponent(recordId)}`
                  : `${base}/api/cloud-db/${encodeURIComponent(item.table)}`;
                const res = await fetchWithTimeout(
                  endpoint,
                  {
                    method: isUpdateOnly ? 'PUT' : 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payloadToSync),
                  },
                  12000
                );
                if (!res.ok) {
                  lastErrorMsg = `HTTP ${res.status}`;
                  return false;
                }
                const json = await res.json().catch(() => ({}));
                if (json?.success === false) {
                  lastErrorMsg = json?.error || 'Falha retornada pelo servidor';
                  return false;
                }
                return true;
              } catch (err: any) {
                lastErrorMsg = err?.message || 'Erro de rede';
                return false;
              }
            })
          );

          syncedAtLeastOne = results.some(Boolean);

          if (syncedAtLeastOne) {
            processedCount++;
            broadcastLocalChange(item.table);
          } else {
            item.attempts += 1;
            item.error = lastErrorMsg || 'Falha ao sincronizar com a nuvem';
            if (item.attempts < 40) {
              remainingQueue.push(item);
            } else {
              await logSyncConflict(
                item.table,
                String(recordId || item.id),
                'timestamp_override',
                'Max retries reached during cloud replay',
                { error: item.error, item }
              );
            }
          }
        } else if (item.action === 'delete') {
          const delId = item.payload?.id;
          if (!delId) {
            processedCount++;
            continue;
          }

          let deletedRemote = false;
          let lastErrorMsg = '';

          const results = await Promise.all(
            bases.map(async (base) => {
              try {
                const res = await fetchWithTimeout(
                  `${base}/api/cloud-db/${encodeURIComponent(item.table)}/${encodeURIComponent(delId)}`,
                  { method: 'DELETE' },
                  10000
                );
                return res.ok || res.status === 404;
              } catch (err: any) {
                lastErrorMsg = err?.message || 'Erro de rede';
                return false;
              }
            })
          );

          deletedRemote = results.some(Boolean);
          if (deletedRemote) {
            processedCount++;
            broadcastLocalChange(item.table);
          } else {
            item.attempts += 1;
            item.error = lastErrorMsg || 'Falha ao remover item na nuvem';
            if (item.attempts < 40) {
              remainingQueue.push(item);
            }
          }
        }
      } catch (err: any) {
        console.warn(`[SyncQueue] Exception replaying item:`, err);
        item.attempts += 1;
        item.error = err?.message || 'Unknown error';
        if (item.attempts < 40) {
          remainingQueue.push(item);
        }
      }
    }
  } finally {
    await persistQueue(remainingQueue);
    isProcessing = false;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('godshop_sync_queue_updated', { detail: { queueLength: remainingQueue.length } }));
    if (processedCount > 0) {
      window.dispatchEvent(new CustomEvent('cloud_sync_completed', { detail: { replayed: processedCount } }));
    }
  }

  return { processed: processedCount, remaining: remainingQueue.length };
}

/**
 * Initializes auto-replay listeners when device comes online, regains focus, or ticks periodically
 */
export function initSyncQueueAutoReplay() {
  if (typeof window === 'undefined') return () => {};

  const handleTrigger = () => {
    replaySyncQueue(true).catch(err => console.warn('[SyncQueue] Auto replay warn:', err));
  };

  const handleVisibility = () => {
    if (document.visibilityState === 'visible') {
      handleTrigger();
    }
  };

  window.addEventListener('online', handleTrigger);
  window.addEventListener('focus', handleTrigger);
  window.addEventListener('godshop_trigger_realtime_sync', handleTrigger);
  document.addEventListener('visibilitychange', handleVisibility);

  const retryTimer = window.setInterval(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine !== false && getPendingQueueLength() > 0) {
      replaySyncQueue(false).catch(() => {});
    }
  }, 15000);

  // Initial load and replay
  loadPendingQueue().then((q) => {
    if ((typeof navigator === 'undefined' || navigator.onLine !== false) && q.length > 0) {
      replaySyncQueue(true).catch(() => {});
    }
  });

  return () => {
    window.removeEventListener('online', handleTrigger);
    window.removeEventListener('focus', handleTrigger);
    window.removeEventListener('godshop_trigger_realtime_sync', handleTrigger);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.clearInterval(retryTimer);
  };
}
