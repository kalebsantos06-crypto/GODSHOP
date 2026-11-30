import { supabase, isSupabaseConfigured } from '../lib/supabase';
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
    // 1. Merge custom_payments dictionary (installment_number -> payment_data/amount)
    const exCust = typeof existing.custom_payments === 'string'
      ? JSON.parse(existing.custom_payments || '{}')
      : (existing.custom_payments || {});

    const incCust = typeof incoming.custom_payments === 'string'
      ? JSON.parse(incoming.custom_payments || '{}')
      : (incoming.custom_payments || {});

    const mergedCust = { ...exCust, ...incCust };

    // Combine paid installment markers from both local and remote
    const allKeys = Array.from(new Set([...Object.keys(exCust), ...Object.keys(incCust)]));
    let paidCount = 0;

    for (const key of allKeys) {
      const exVal = exCust[key];
      const incVal = incCust[key];
      if (exVal || incVal) {
        mergedCust[key] = incVal || exVal;
        paidCount++;
      }
    }

    if (Object.keys(mergedCust).length > 0) {
      merged.custom_payments = JSON.stringify(mergedCust);
    }

    // 2. Ensure installments_paid is never decremented unless explicitly reset
    const exPaid = Number(existing.installments_paid) || 0;
    const incPaid = Number(incoming.installments_paid) || 0;
    const maxPaid = Math.max(exPaid, incPaid, paidCount);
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

function getLocalFallbackSaleRecord(recordId?: string): any | null {
  if (!recordId || typeof localStorage === 'undefined') return null;
  try {
    const rows = getCachedLocalJson<any[]>('db_fallback_sales', []);
    if (!Array.isArray(rows)) return null;
    return rows.find((r: any) => r && r.id === recordId) || null;
  } catch {
    return null;
  }
}

function buildSanitizedSaleUpsertPayload(rawSale: any): any {
  const clean = { ...(rawSale || {}) };
  const computedFields = [
    'installments_list',
    'client',
    'iphone',
    'console',
    'supplier',
    'first_installment_date_formatted',
    'client_name',
    'item_name',
    'promissory_config',
    'document_version',
    'formalization_snapshot',
    'formalization_history',
    'witness1_name',
    'witness1_cpf',
    'witness1_signature',
    'witness2_name',
    'witness2_cpf',
    'witness2_signature',
  ];
  computedFields.forEach(col => delete clean[col]);

  const rawFreq = typeof clean.installment_frequency === 'string' ? clean.installment_frequency.trim().toLowerCase() : '';
  if (rawFreq.startsWith('seman')) clean.installment_frequency = 'Semanal';
  else if (rawFreq.startsWith('quinzen')) clean.installment_frequency = 'Quinzenal';
  else clean.installment_frequency = 'Mensal';

  if (clean.first_installment_date === '') clean.first_installment_date = null;
  if (!clean.sale_date || clean.sale_date === '') clean.sale_date = new Date().toISOString();
  if (clean.sell_price !== undefined) clean.sell_price = Number(clean.sell_price) || 0;
  if (clean.down_payment !== undefined) clean.down_payment = Number(clean.down_payment) || 0;
  if (clean.buy_price !== undefined) clean.buy_price = Number(clean.buy_price) || 0;
  if (clean.installments !== undefined) clean.installments = Number(clean.installments) || 1;
  if (clean.installments_paid !== undefined) clean.installments_paid = Number(clean.installments_paid) || 0;

  if (!clean.user_id && typeof localStorage !== 'undefined') {
    try {
      const cached = localStorage.getItem('auth_cached_user');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed?.id) clean.user_id = parsed.id;
      }
      if (!clean.user_id) {
        const lastId = localStorage.getItem('last_known_user_id');
        if (lastId) clean.user_id = lastId;
      }
    } catch {}
  }

  return clean;
}

function extractMissingCol(err: any): string | null {
  const msg = String(err?.message || '');
  const pgrstMatch = msg.match(/Could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/"([^"]+)"/) || msg.match(/column ['"](.+?)['"]/i);
  return pgMatch?.[1] || null;
}

async function upsertSaleWithFallbackColumns(salePayload: any): Promise<{ error: any }> {
  let payload = buildSanitizedSaleUpsertPayload(salePayload);
  for (let attempt = 0; attempt < 15; attempt++) {
    const { error } = await supabase.from('sales').upsert(payload, { onConflict: 'id' });
    if (!error) return { error: null };
    if (error.code === '23514' || String(error.message || '').includes('installment_frequency')) {
      payload = { ...payload, installment_frequency: 'Mensal' };
      continue;
    }
    if (error.code === '42703' || error.code === 'PGRST204' || String(error.message || '').includes('column')) {
      const col = extractMissingCol(error);
      if (col && col in payload) {
        delete payload[col];
        continue;
      }
    }
    return { error };
  }
  return { error: null };
}

/**
 * Returns current pending queue length
 */
export function getPendingQueueLength(): number {
  return getLocalStorageQueue().length;
}

/**
 * Replays queued offline operations against Supabase with idempotency and retry backoff
 */
export async function replaySyncQueue(): Promise<{ processed: number; remaining: number }> {
  if (isProcessing) return { processed: 0, remaining: getLocalStorageQueue().length };
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { processed: 0, remaining: getLocalStorageQueue().length };
  if (!isSupabaseConfigured()) return { processed: 0, remaining: 0 };

  const queue = await loadPendingQueue();
  if (queue.length === 0) return { processed: 0, remaining: 0 };

  isProcessing = true;
  let processedCount = 0;
  const remainingQueue: QueueItem[] = [];
  const nowTs = Date.now();

  for (const item of queue) {
    // Jittered exponential backoff: prevent concurrent retry spikes across queued items
    if (item.attempts > 0 && item.lastAttemptTs) {
      const baseWait = Math.min(3000 * Math.pow(1.5, item.attempts), 60000);
      const jitter = Math.floor(Math.random() * 500);
      if (nowTs - item.lastAttemptTs < baseWait + jitter) {
        remainingQueue.push(item);
        continue;
      }
    }

    try {
      item.lastAttemptTs = nowTs;

      if (item.action === 'upsert' || item.action === 'update') {
        const payloadToSync = item.payload;

        // Guard: skip/discard mutations for records already deleted locally
        if (payloadToSync?.id && isRecordDeletedLocally(item.table, payloadToSync.id)) {
          processedCount++;
          continue;
        }

        let parsedPayments: any = {};
        if (item.table === 'sales') {
          try {
            parsedPayments = typeof payloadToSync.custom_payments === 'string'
              ? JSON.parse(payloadToSync.custom_payments || '{}')
              : (payloadToSync.custom_payments || {});
          } catch {
            parsedPayments = {};
          }
        }

        const { error } = item.table === 'sales' ? await supabase.rpc('rpc_merge_sale_payments', {
          p_sale_id: payloadToSync.id,
          p_new_payments: parsedPayments,
          p_signature_data: payloadToSync.signature_data,
          p_signed_at: payloadToSync.signed_at,
          p_signed_ip: payloadToSync.signed_ip
        }) : await supabase.from(item.table).upsert(payloadToSync, { onConflict: 'id' });

        if (error) {
          const errMsg = String(error?.message || '');
          const isSaleNotFound = item.table === 'sales' && (error?.code === 'P0002' || /venda inexistente/i.test(errMsg));

          if (isSaleNotFound) {
            if (isRecordDeletedLocally('sales', payloadToSync?.id)) {
              processedCount++;
              continue;
            }

            const localSale = getLocalFallbackSaleRecord(payloadToSync?.id);
            const mergedSale = localSale ? { ...localSale, ...payloadToSync } : payloadToSync;
            const hasCompleteSale =
              mergedSale &&
              mergedSale.sell_price !== undefined &&
              (Boolean(localSale) || Boolean(mergedSale.sale_date) || Boolean(mergedSale.client_id) || Array.isArray(mergedSale.items));

            if (hasCompleteSale && item.action === 'upsert') {
              const { error: upsertErr } = await upsertSaleWithFallbackColumns(mergedSale);
              if (!upsertErr) {
                processedCount++;
                broadcastLocalChange('sales');
                continue;
              }
              console.warn(`[SyncQueue] Fallback upsert failed for sales (${payloadToSync.id}):`, upsertErr);
              item.attempts += 1;
              item.error = upsertErr.message;
              if (item.attempts < 25) {
                remainingQueue.push(item);
              } else {
                await logSyncConflict(item.table, item.payload.id, 'timestamp_override', 'Max retries reached after P0002 upsert fallback', { error: upsertErr.message, item });
              }
              continue;
            }

            // Orphaned/stale update for a sale that no longer exists on the server: discard cleanly instead of retrying P0002 forever
            await logSyncConflict('sales', payloadToSync.id, 'timestamp_override', 'Venda inexistente no servidor (P0002); pendência órfã descartada', {
              error: errMsg,
              action: item.action,
            });
            processedCount++;
            continue;
          }

          // Fallback when rpc_merge_sale_payments rejects legacy numeric keys in custom_payments (e.g. {"1": 107.33})
          const isLegacyPaymentFormat = item.table === 'sales' && /pagamento inv[aá]lido|p_new_payments/i.test(errMsg);
          if (isLegacyPaymentFormat) {
            const localSale = getLocalFallbackSaleRecord(payloadToSync?.id);
            const mergedSale = localSale ? { ...localSale, ...payloadToSync } : payloadToSync;
            const patchPayload = buildSanitizedSaleUpsertPayload(mergedSale);
            const { error: directErr } = localSale || mergedSale.sell_price !== undefined
              ? await upsertSaleWithFallbackColumns(mergedSale)
              : await supabase.from('sales').update(patchPayload).eq('id', payloadToSync.id);

            if (!directErr) {
              processedCount++;
              broadcastLocalChange('sales');
              continue;
            }
          }

          // Fallback for missing columns (e.g. 42703: column "updated_at" of relation "sales" does not exist)
          const isColumnMissing = error?.code === '42703' || error?.code === 'PGRST204' || /does not exist|column|Could not find/i.test(errMsg);
          if (isColumnMissing) {
            if (item.table === 'sales') {
              const localSale = getLocalFallbackSaleRecord(payloadToSync?.id);
              const mergedSale = localSale ? { ...localSale, ...payloadToSync } : payloadToSync;
              const { error: fallbackErr } = await upsertSaleWithFallbackColumns(mergedSale);
              if (!fallbackErr) {
                processedCount++;
                broadcastLocalChange('sales');
                continue;
              }
            } else {
              const missingCol = extractMissingCol(error);
              if (missingCol && missingCol in payloadToSync) {
                delete payloadToSync[missingCol];
                const { error: retryErr } = await supabase.from(item.table).upsert(payloadToSync, { onConflict: 'id' });
                if (!retryErr) {
                  processedCount++;
                  broadcastLocalChange(item.table);
                  continue;
                }
              }
            }
          }

          console.warn(`[SyncQueue] Replay error for ${item.table} (${item.payload.id}):`, error);
          item.attempts += 1;
          item.error = error.message;
          // Retain item for up to 25 retry attempts
          if (item.attempts < 25) {
            remainingQueue.push(item);
          } else {
            await logSyncConflict(item.table, item.payload.id, 'timestamp_override', 'Max retries reached', { error: error.message, item });
          }
        } else {
          processedCount++;
          broadcastLocalChange(item.table);
        }
      } else if (item.action === 'delete') {
        const { error } = await supabase.from(item.table).delete().eq('id', item.payload.id);
        if (error) {
          console.warn(`[SyncQueue] Delete error for ${item.table}:`, error);
          item.attempts += 1;
          item.error = error.message;
          if (item.attempts < 25) {
            remainingQueue.push(item);
          }
        } else {
          processedCount++;
          broadcastLocalChange(item.table);
        }
      }
    } catch (err: any) {
      console.warn(`[SyncQueue] Exception replaying item:`, err);
      item.attempts += 1;
      item.error = err?.message || 'Unknown error';
      if (item.attempts < 25) {
        remainingQueue.push(item);
      }
    }
  }

  await persistQueue(remainingQueue);
  isProcessing = false;

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('godshop_sync_queue_updated', { detail: { queueLength: remainingQueue.length } }));
  }

  return { processed: processedCount, remaining: remainingQueue.length };
}

/**
 * Initializes auto-replay listeners when device comes online or regains focus
 */
export function initSyncQueueAutoReplay() {
  if (typeof window === 'undefined') return () => {};

  const handleOnline = () => {
    replaySyncQueue().catch(err => console.warn('[SyncQueue] Auto replay warn:', err));
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('focus', handleOnline);
  
  // Initial load and replay
  loadPendingQueue().then((q) => {
    if (navigator.onLine && q.length > 0) {
      replaySyncQueue().catch(() => {});
    }
  });

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('focus', handleOnline);
  };
}
