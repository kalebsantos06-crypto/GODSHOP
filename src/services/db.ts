import { supabase, clearStaleAuthTokens } from '../lib/supabase';
import { iPhone, Client, Supplier, Sale, PriceTableItem, Console, ProductPhoto, Product } from '../types';
import { broadcastLocalChange, triggerRealtimeSyncNow } from './realtime';
import { enqueueOfflineOperation, removeOfflineOperationsForRecord, replaySyncQueue } from './syncQueue';
import { safeSetLocalStorage, safeSaveStoreSetting } from '../utils/imageStorageUtils';
import {
  getStoredFormalizationState,
  getStoredPromissoryConfig,
  saveStoredFormalizationState,
  saveStoredPromissoryConfig,
} from '../lib/promissoryNote';
import {
  getCachedLocalJson,
  primeCachedLocalJson,
  invalidateCachedLocalJson,
  runCoalescedRead,
  invalidateReadCache,
} from './smartCache';
import { ANNUAL_CLOSINGS_STORAGE_KEY, mergeAnnualClosingsStates } from './annualClosingService';
import {
  getMirroredTable,
  setMirroredTable,
  hydrateTableMirrorFromIdb,
  waitForPendingTableMirrorWrites,
  stripRedundantSaleRelations,
} from './tableMirrorIdb';

if (typeof window !== 'undefined') {
  void hydrateTableMirrorFromIdb();
}

let authenticatedUserId: string | null = null;
let lastKnownUserIdFromRows: string | null = null;
let isSeeding = false;
let seedingPromise: Promise<void> | null = null;
const missingColumnsByTable: Record<string, Set<string>> = {};

function extractMissingColumnName(error: any): string | null {
  const msg = String(error?.message || '');
  const pgrstMatch = msg.match(/Could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/"([^"]+)"/) || msg.match(/column ['"](.+?)['"]/i);
  return pgMatch?.[1] || null;
}

// Listen for auth state changes to keep authenticatedUserId in sync
supabase.auth.onAuthStateChange((event, session) => {
  if (session?.user) {
    authenticatedUserId = session.user.id;
  } else if (event === 'SIGNED_OUT') {
    authenticatedUserId = null;
    lastKnownUserIdFromRows = null;
  }
});

let userIdLookupInFlight: Promise<string | null> | null = null;
let lastUserIdLookupTs = 0;

export const getCurrentUserId = async () => {
  const now = Date.now();
  if (authenticatedUserId && now - lastUserIdLookupTs < 15000) {
    return authenticatedUserId;
  }
  if (userIdLookupInFlight) {
    return userIdLookupInFlight;
  }

  userIdLookupInFlight = (async () => {
    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (error) {
        const msg = (error.message || '').toLowerCase();
        if (msg.includes('refresh token') || msg.includes('not found')) {
          clearStaleAuthTokens();
        }
      } else if (session?.user) {
        authenticatedUserId = session.user.id;
        lastUserIdLookupTs = Date.now();
        return session.user.id;
      }

      // Check local cached session before triggering a network /auth/v1/user call
      try {
        const cachedUserStr = localStorage.getItem('auth_cached_user');
        if (cachedUserStr) {
          const cachedUser = JSON.parse(cachedUserStr);
          if (cachedUser && cachedUser.id) {
            authenticatedUserId = cachedUser.id;
            lastUserIdLookupTs = Date.now();
            return cachedUser.id;
          }
        }
      } catch (e) {}

      if (typeof navigator !== 'undefined' && navigator.onLine) {
        const { data: { user }, error: userError } = await supabase.auth.getUser();
        if (userError) {
          const msg = (userError.message || '').toLowerCase();
          if (msg.includes('refresh token') || msg.includes('not found')) {
            clearStaleAuthTokens();
          }
        } else if (user) {
          authenticatedUserId = user.id;
          lastUserIdLookupTs = Date.now();
          return user.id;
        }
      }
    } catch (e: any) {
      const msg = (e?.message || '').toLowerCase();
      if (msg.includes('refresh token') || msg.includes('not found')) {
        clearStaleAuthTokens();
      }
    }

    try {
      const lastKnownId = localStorage.getItem('last_known_user_id');
      if (lastKnownId) {
        authenticatedUserId = lastKnownId;
        lastUserIdLookupTs = Date.now();
        return lastKnownId;
      }
    } catch (e) {
      // Local fallback
    }

    return authenticatedUserId || lastKnownUserIdFromRows;
  })().finally(() => {
    userIdLookupInFlight = null;
  });

  return userIdLookupInFlight;
};

const tryCacheUserIdFromRows = (rows: any[]) => {
  if (rows && rows.length > 0) {
    for (const row of rows) {
      if (row && row.user_id ) {
        lastKnownUserIdFromRows = row.user_id;
        break;
      }
    }
  }
};

export function sanitizeIphoneForSupabase(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };

  delete clean.supplier;
  delete clean.supplier_name;
  delete clean.client;
  delete clean.iphone;
  delete clean.console;

  if (clean.battery_health !== undefined && clean.battery_health !== null) {
    if (typeof clean.battery_health === 'string') {
      const digits = clean.battery_health.replace(/[^0-9]/g, '');
      clean.battery_health = digits ? parseInt(digits, 10) : null;
    } else if (typeof clean.battery_health === 'number') {
      clean.battery_health = isNaN(clean.battery_health) ? null : Math.round(clean.battery_health);
    } else {
      clean.battery_health = null;
    }
  } else {
    clean.battery_health = null;
  }

  if (clean.condition && typeof clean.condition === 'string') {
    const lower = clean.condition.toLowerCase();
    if (lower.includes('lacrad')) {
      clean.condition = 'lacrado';
    } else if (lower.includes('seminov')) {
      clean.condition = 'seminovo';
    }
  }

  if (clean.buy_price !== undefined) clean.buy_price = Number(clean.buy_price) || 0;
  if (clean.sell_price !== undefined) clean.sell_price = clean.sell_price ? Number(clean.sell_price) || null : null;
  if (clean.cost_price !== undefined) clean.cost_price = clean.cost_price ? Number(clean.cost_price) || null : null;

  if (!clean.buy_date || clean.buy_date === '') clean.buy_date = null;

  return clean;
}

export function sanitizeConsoleForSupabase(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };

  delete clean.supplier;
  delete clean.supplier_name;
  delete clean.client;
  delete clean.iphone;
  delete clean.console;

  if (clean.condition && typeof clean.condition === 'string') {
    const lower = clean.condition.toLowerCase();
    if (lower.includes('lacrad')) {
      clean.condition = 'lacrado';
    } else if (lower.includes('seminov')) {
      clean.condition = 'seminovo';
    }
  }

  if (clean.buy_price !== undefined) clean.buy_price = Number(clean.buy_price) || 0;
  if (clean.sell_price !== undefined) clean.sell_price = clean.sell_price ? Number(clean.sell_price) || null : null;
  if (!clean.buy_date || clean.buy_date === '') clean.buy_date = null;

  return clean;
}

export function sanitizeClientForSupabase(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };

  delete clean.sales;
  delete clean.purchases;
  delete clean.total_spent;
  delete clean.client_name;

  ['birth_date', 'token_expira_em', 'created_at', 'updated_at'].forEach(field => {
    if (clean[field] === '') clean[field] = null;
  });

  return clean;
}

export function sanitizeSupplierForSupabase(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };

  delete clean.iphones;
  delete clean.consoles;
  delete clean.products;
  delete clean.purchases;

  ['created_at', 'updated_at'].forEach(field => {
    if (clean[field] === '') clean[field] = null;
  });

  return clean;
}

export function sanitizeFiscalConfigForSupabase(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };
  delete clean.client;
  delete clean.supplier;
  delete clean.iphones;
  delete clean.consoles;
  ['created_at', 'updated_at'].forEach(field => {
    if (clean[field] === '') clean[field] = null;
  });
  return clean;
}

export function sanitizeProductForSupabase(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };
  delete clean.supplier;
  delete clean.supplier_name;

  if (clean.supplier_id === '' || clean.supplier_id === undefined) {
    clean.supplier_id = null;
  }
  if (clean.buy_price !== undefined) clean.buy_price = Number(clean.buy_price) || 0;
  if (clean.sell_price !== undefined) {
    clean.sell_price = clean.sell_price !== null && clean.sell_price !== '' ? Number(clean.sell_price) || 0 : 0;
  }
  if (clean.stock_quantity !== undefined) {
    const qty = Math.max(0, Math.round(Number(clean.stock_quantity) || 0));
    clean.stock_quantity = qty;
    if (qty <= 0) {
      clean.status = 'vendido';
    } else if (!clean.status) {
      clean.status = 'disponivel';
    }
  }
  if (clean.status === 'vendido' && clean.stock_quantity === undefined) {
    clean.stock_quantity = 0;
  }
  ['created_at', 'updated_at'].forEach(field => {
    if (clean[field] === '') clean[field] = null;
  });
  return clean;
}

export function sanitizeSaleForSupabase(item: any): any {
  if (!item || typeof item !== 'object') return item;
  const clean = { ...item };

  const salesCalculatedFields = [
    'installments_list', 
    'client', 
    'iphone', 
    'console', 
    'supplier',
    'first_installment_date_formatted',
    'client_name',
    'item_name',
    'updated_at',
    'promissory_config',
    'document_version',
    'formalization_snapshot',
    'formalization_history'
  ];
  salesCalculatedFields.forEach(col => delete clean[col]);

  if (clean.witness1_name || clean.witness1_cpf || clean.witness1_signature || clean.witness2_name || clean.witness2_cpf || clean.witness2_signature) {
    let sigObj: any = {};
    if (clean.signature_data) {
      if (typeof clean.signature_data === 'string') {
        try { sigObj = JSON.parse(clean.signature_data); } catch (e) { sigObj = { raw: clean.signature_data }; }
      } else if (typeof clean.signature_data === 'object') {
        sigObj = { ...clean.signature_data };
      }
    }
    sigObj.witness1_name = clean.witness1_name || sigObj.witness1_name;
    sigObj.witness1_cpf = clean.witness1_cpf || sigObj.witness1_cpf;
    sigObj.witness1_signature = clean.witness1_signature || sigObj.witness1_signature;
    sigObj.witness2_name = clean.witness2_name || sigObj.witness2_name;
    sigObj.witness2_cpf = clean.witness2_cpf || sigObj.witness2_cpf;
    sigObj.witness2_signature = clean.witness2_signature || sigObj.witness2_signature;
    clean.signature_data = JSON.stringify(sigObj);
  }

  delete clean.witness1_name;
  delete clean.witness1_cpf;
  delete clean.witness1_signature;
  delete clean.witness2_name;
  delete clean.witness2_cpf;
  delete clean.witness2_signature;

  const validFrequencies = ['Semanal', 'Quinzenal', 'Mensal'];
  let freq = clean.installment_frequency;
  if (freq && typeof freq === 'string' && freq.trim()) {
    const lower = freq.trim().toLowerCase();
    if (lower.startsWith('seman')) freq = 'Semanal';
    else if (lower.startsWith('quinzen')) freq = 'Quinzenal';
    else freq = 'Mensal';
  } else {
    freq = 'Mensal';
  }
  clean.installment_frequency = freq;

  if (clean.first_installment_date === '') clean.first_installment_date = null;
  if (!clean.sale_date || clean.sale_date === '') clean.sale_date = new Date().toISOString();

  if (clean.sell_price !== undefined) clean.sell_price = Number(clean.sell_price) || 0;
  if (clean.down_payment !== undefined) clean.down_payment = Number(clean.down_payment) || 0;
  if (clean.buy_price !== undefined) clean.buy_price = Number(clean.buy_price) || 0;
  if (clean.installments !== undefined) clean.installments = Number(clean.installments) || 1;
  if (clean.installments_paid !== undefined) clean.installments_paid = Number(clean.installments_paid) || 0;

  return clean;
}

export function normalizeInstallmentFrequency(val: any): 'Semanal' | 'Quinzenal' | 'Mensal' | null {
  if (!val || typeof val !== 'string') return null;
  const lower = val.trim().toLowerCase();
  if (!lower) return null;
  if (lower.startsWith('seman')) return 'Semanal';
  if (lower.startsWith('quinzen')) return 'Quinzenal';
  if (lower.startsWith('mens')) return 'Mensal';
  return null;
}

export function getStoredInstallmentFrequency(saleId?: string): 'Semanal' | 'Quinzenal' | 'Mensal' | null {
  if (!saleId || typeof window === 'undefined') return null;
  try {
    return normalizeInstallmentFrequency(localStorage.getItem(`inst_freq_${saleId}`));
  } catch (e) {
    return null;
  }
}

export function isExplicitMensalOverride(saleId?: string): boolean {
  if (!saleId || typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(`inst_freq_explicit_${saleId}`) === 'Mensal';
  } catch (e) {
    return false;
  }
}

export function saveStoredInstallmentFrequency(saleId: string, freq: any, explicit = false) {
  if (!saleId || typeof window === 'undefined') return;
  const normalized = normalizeInstallmentFrequency(freq);
  if (!normalized) return;
  try {
    localStorage.setItem(`inst_freq_${saleId}`, normalized);
    if (explicit) {
      if (normalized === 'Mensal') {
        localStorage.setItem(`inst_freq_explicit_${saleId}`, 'Mensal');
      } else {
        localStorage.removeItem(`inst_freq_explicit_${saleId}`);
      }
    }
  } catch (e) {}
}

export function resolveBestInstallmentFrequency(
  saleId: string | undefined,
  ...candidates: Array<any>
): 'Semanal' | 'Quinzenal' | 'Mensal' {
  const normalized = candidates
    .map(c => normalizeInstallmentFrequency(c))
    .filter((c): c is 'Semanal' | 'Quinzenal' | 'Mensal' => Boolean(c));

  if (isExplicitMensalOverride(saleId)) {
    return normalized[0] || 'Mensal';
  }

  const nonMensal = normalized.find(f => f === 'Semanal' || f === 'Quinzenal');
  if (nonMensal) return nonMensal;

  const stored = getStoredInstallmentFrequency(saleId);
  if (stored === 'Semanal' || stored === 'Quinzenal') return stored;

  return normalized[0] || stored || 'Mensal';
}

export function getStoredInstallmentCount(saleId?: string): number | null {
  if (!saleId || typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`inst_count_${saleId}`);
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 1 ? Math.round(parsed) : null;
  } catch (e) {
    return null;
  }
}

export function isExplicitSingleInstallmentOverride(saleId?: string): boolean {
  if (!saleId || typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(`inst_count_explicit_${saleId}`) === '1';
  } catch (e) {
    return false;
  }
}

export function saveStoredInstallmentCount(saleId: string, count: any, explicit = false) {
  if (!saleId || typeof window === 'undefined') return;
  const num = Math.round(Number(count) || 1);
  const validCount = num >= 1 ? num : 1;
  try {
    localStorage.setItem(`inst_count_${saleId}`, String(validCount));
    if (explicit) {
      if (validCount === 1) {
        localStorage.setItem(`inst_count_explicit_${saleId}`, '1');
      } else {
        localStorage.removeItem(`inst_count_explicit_${saleId}`);
      }
    }
  } catch (e) {}
}

function getSaleTimestamp(item: any): number {
  if (!item || typeof item !== 'object') return 0;
  const ts = new Date(item.updated_at || item.created_at || 0).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

export function resolveBestInstallments(
  saleId: string | undefined,
  ...candidates: Array<any>
): number {
  const entries = candidates
    .filter(c => c !== null && c !== undefined)
    .map((c, idx) => {
      if (typeof c === 'number' || typeof c === 'string') {
        const val = Math.round(Number(c));
        return { count: Number.isFinite(val) && val >= 1 ? val : 0, time: 0, idx };
      }
      const val = Math.round(Number(c.installments));
      return {
        count: Number.isFinite(val) && val >= 1 ? val : 0,
        time: getSaleTimestamp(c),
        idx
      };
    })
    .filter(e => e.count >= 1)
    .sort((a, b) => (b.time !== a.time ? b.time - a.time : a.idx - b.idx));

  if (isExplicitSingleInstallmentOverride(saleId)) {
    return entries[0]?.count || 1;
  }

  const multi = entries.find(e => e.count > 1);
  if (multi) return multi.count;

  const stored = getStoredInstallmentCount(saleId);
  if (stored && stored > 1) return stored;

  return entries[0]?.count || stored || 1;
}

// --- LOCAL STORAGE RESILIENCY ENGINE & REAL-TIME CLOUD SYNC ---
export const recordLocalDelete = (table: string, id: string) => {
  try {
    if (!id) return;
    const key = `db_deleted_${table}`;
    const existing = getCachedLocalJson<string[]>(key, []);
    if (!existing.includes(id)) {
      const next = [...existing, id];
      const serialized = JSON.stringify(next);
      localStorage.setItem(key, serialized);
      primeCachedLocalJson(key, serialized, next);
    }
    invalidateReadCache(table);
  } catch (e) {
    console.warn('Error recording local delete:', e);
  }
};

export const clearLocalDeleteRecord = (table: string, id: string) => {
  try {
    if (!id) return;
    const key = `db_deleted_${table}`;
    const existing = getCachedLocalJson<string[]>(key, []);
    const filtered = existing.filter(item => item !== id);
    const serialized = JSON.stringify(filtered);
    localStorage.setItem(key, serialized);
    primeCachedLocalJson(key, serialized, filtered);
    invalidateReadCache(table);
  } catch (e) {
    console.warn('Error clearing local delete record:', e);
  }
};

export const clearLocalDeleteRecords = (table: string, ids: string[]) => {
  try {
    if (!Array.isArray(ids) || ids.length === 0) return;
    const key = `db_deleted_${table}`;
    const existing = getCachedLocalJson<string[]>(key, []);
    if (existing.length === 0) return;
    const removeSet = new Set(ids.filter(Boolean));
    const filtered = existing.filter(item => !removeSet.has(item));
    if (filtered.length !== existing.length) {
      const serialized = JSON.stringify(filtered);
      try {
        localStorage.setItem(key, serialized);
      } catch {}
      primeCachedLocalJson(key, serialized, filtered);
      invalidateReadCache(table);
    }
  } catch (e) {
    console.warn('Error clearing local delete records:', e);
  }
};

export const getLocalDeletedIds = (table: string): string[] => {
  try {
    return getCachedLocalJson<string[]>(`db_deleted_${table}`, []);
  } catch (e) {
    return [];
  }
};

const getKnownClientIdSet = (): Set<string> | undefined => {
  const mirrored = getMirroredTable('clients');
  if (Array.isArray(mirrored) && mirrored.length > 0) {
    return new Set(mirrored.filter((c: any) => c?.id).map((c: any) => String(c.id)));
  }
  const lsClients = getCachedLocalJson<any[]>('db_fallback_clients', []);
  if (Array.isArray(lsClients) && lsClients.length > 0) {
    return new Set(lsClients.filter((c: any) => c?.id).map((c: any) => String(c.id)));
  }
  return undefined;
};

const getLocalData = (table: string): any[] => {
  try {
    const mirrored = getMirroredTable(table);
    const lsItems = getCachedLocalJson<any[]>(`db_fallback_${table}`, []);
    let items: any[] = [];

    if (Array.isArray(mirrored) && mirrored.length > 0) {
      if (Array.isArray(lsItems) && lsItems.length > 0) {
        // Prefer full mirrored rows while preserving any extra IDs present only in localStorage
        const byId = new Map<string, any>();
        for (const it of lsItems) {
          if (it?.id) byId.set(String(it.id), it);
        }
        for (const it of mirrored) {
          if (it?.id) byId.set(String(it.id), it);
        }
        items = Array.from(byId.values());
      } else {
        items = mirrored;
      }
    } else if (Array.isArray(lsItems)) {
      items = lsItems;
    }

    if (items.length === 0) return [];
    const deletedIds = getLocalDeletedIds(table);
    if (deletedIds.length > 0) {
      const deletedSet = new Set(deletedIds);
      return items.filter(item => item && item.id && !deletedSet.has(item.id));
    }
    return [...items];
  } catch (e) {
    console.error(`Error reading local data for ${table}:`, e);
    return [];
  }
};

let hasPendingCloudPush = false;
let needsFollowupPush = false;
let cloudPushTimeout: any = null;
const scheduleCloudPush = (delayMs = 550) => {
  hasPendingCloudPush = true;
  if (cloudPushTimeout) clearTimeout(cloudPushTimeout);
  cloudPushTimeout = setTimeout(() => {
    cloudPushTimeout = null;
    db.pushToCloud(true).catch(() => {});
  }, delayMs);
};

const sanitizeForLocalStorage = (table: string, data: any[]): any[] => {
  if (!Array.isArray(data)) return [];

  // NEVER slice business records; only compact redundant joined relations in sales
  // and oversized thumbnails in disposable product_photos.
  const baseRows =
    table === 'sales'
      ? stripRedundantSaleRelations(table, data, getKnownClientIdSet())
      : data;

  if (table !== 'product_photos') return baseRows;

  return baseRows.map(item => {
    if (!item || typeof item !== 'object') return item;
    if (item.photo_base64 && typeof item.photo_base64 === 'string' && item.photo_base64.length > 500) {
      return { ...item, photo_base64: '[truncated]' };
    }
    return item;
  });
};

const setLocalData = (table: string, data: any[], skipBroadcast = false): Promise<void> => {
  const fullData = Array.isArray(data) ? data : [];
  // 1. ALWAYS persist the 100% full, unsliced table in memory + IndexedDB
  const mirrorPromise = setMirroredTable(table, fullData);

  try {
    const storageKey = `db_fallback_${table}`;
    const compacted = sanitizeForLocalStorage(table, fullData);
    const jsonStr = JSON.stringify(compacted);

    const existingRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
    if (existingRaw === jsonStr) {
      primeCachedLocalJson(storageKey, jsonStr, compacted);
      if (!skipBroadcast) {
        invalidateReadCache(table);
        broadcastLocalChange(table);
        scheduleCloudPush();
      }
      return mirrorPromise;
    }

    // Attempt to save full (relation-compacted, unsliced) array to localStorage
    const saved = safeSetLocalStorage(storageKey, jsonStr);
    if (saved) {
      primeCachedLocalJson(storageKey, jsonStr, compacted);
    } else {
      // localStorage is full (common on Android WebView ~5MB cap); DO NOT slice records!
      // Full lossless copy is already safely stored in memory + IndexedDB mirror.
      invalidateCachedLocalJson(storageKey);
    }

    if (!skipBroadcast) {
      invalidateReadCache(table);
      broadcastLocalChange(table);
      scheduleCloudPush();
    }
  } catch (e) {
    // Full copy remains safely in memory + IndexedDB mirror
  }

  return mirrorPromise;
};

const isConnectionError = (_err: any): boolean => {
  return true;
};

const notifyOffline = (err: any) => {
  console.warn('Supabase Connection Blocked / Offline. Operating in LocalStorage fallback mode.', err);
  window.dispatchEvent(new CustomEvent('supabase_offline_status', { detail: { offline: true, error: err } }));
};

const generateId = (): string => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
};

// --- SERVER CLOUD DATABASE ENGINE (MULTI-DEVICE SYNCHRONIZATION) ---
let lastCloudApiCheck = 0;
let cloudApiAvailable = true;
const CLOUD_API_RETRY_INTERVAL = 5000; // Fast 5s backoff for passive reads; writes always try immediately
const PRODUCTION_CLOUD_URL = 'https://godshop.pages.dev';

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    cloudApiAvailable = true;
    lastCloudApiCheck = 0;
  });
}

const shouldAttemptCloudFetch = (): boolean => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (!cloudApiAvailable && Date.now() - lastCloudApiCheck < CLOUD_API_RETRY_INTERVAL) {
    return false;
  }
  return true;
};

const isOnlineForCloudWrite = (): boolean => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return true;
};

export const canAttemptCloudApi = (): boolean => shouldAttemptCloudFetch();

export const markCloudApiStatus = (available: boolean): void => {
  cloudApiAvailable = available;
  if (available) {
    lastCloudApiCheck = 0;
  } else {
    lastCloudApiCheck = Date.now();
  }
};

export const getCloudApiUrl = (endpoint: string): string => {
  let baseUrl = '';
  if (typeof window !== 'undefined') {
    const customServer = localStorage.getItem('custom_cloud_server_url');
    const origin = window.location.origin || '';
    const isCapacitorNative =
      Boolean((window as any).Capacitor?.isNativePlatform?.()) ||
      origin.startsWith('capacitor:') ||
      origin.startsWith('file:') ||
      ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
        !window.location.port);
    const isHttpWebOrigin =
      !isCapacitorNative &&
      Boolean(origin) &&
      origin.startsWith('http');

    if (
      customServer &&
      customServer.startsWith('http') &&
      !(origin.startsWith('https://') && customServer.startsWith('http://'))
    ) {
      baseUrl = customServer.replace(/\/$/, '');
    } else if (isHttpWebOrigin) {
      baseUrl = origin;
    } else {
      const customDomain = localStorage.getItem('custom_app_domain');
      if (customDomain && customDomain.startsWith('http')) {
        baseUrl = customDomain.replace(/\/$/, '');
      }
    }
  }
  if (!baseUrl) {
    baseUrl = PRODUCTION_CLOUD_URL;
  }
  const cleanBase = baseUrl.replace(/\/$/, '');
  const cleanEnd = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${cleanBase}${cleanEnd}`;
};

export const getCloudTargetBases = (): string[] => {
  const primary = getCloudApiUrl('').replace(/\/$/, '');
  const bases = [primary];
  if (typeof window !== 'undefined') {
    try {
      const origin = (window.location.origin || '').replace(/\/$/, '');
      if (origin && origin.startsWith('http') && !bases.includes(origin)) {
        bases.push(origin);
      }
    } catch {}
  }
  if (!bases.includes(PRODUCTION_CLOUD_URL)) {
    bases.push(PRODUCTION_CLOUD_URL);
  }
  return Array.from(new Set(bases.filter(Boolean)));
};

const fetchWithCloudTimeout = async (url: string, init: RequestInit, timeoutMs = 12000): Promise<Response> => {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const tId = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...init,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
  } finally {
    if (tId) clearTimeout(tId);
  }
};

export const checkD1CloudHealth = async (): Promise<{
  ok: boolean;
  engine?: string;
  database?: string;
  binding?: string;
  url: string;
  latencyMs?: number;
  error?: string;
}> => {
  const healthUrl = getCloudApiUrl('/api/d1/health');
  const start = Date.now();
  try {
    const res = await fetchWithCloudTimeout(healthUrl, { method: 'GET', cache: 'no-store' }, 5000);
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const json = await res.json();
      if (json?.ok) {
        markCloudApiStatus(true);
        return {
          ok: true,
          engine: json.engine || 'cloudflare-d1-sqlite',
          database: json.database || 'godshop-db',
          binding: json.binding || 'DB',
          url: getCloudApiUrl(''),
          latencyMs: Date.now() - start
        };
      }
    }
    const errJson = ct.includes('application/json') ? await res.json().catch(() => ({})) : {};
    markCloudApiStatus(false);
    return {
      ok: false,
      url: getCloudApiUrl(''),
      error: errJson?.error || `HTTP ${res.status}`
    };
  } catch (e: any) {
    markCloudApiStatus(false);
    return {
      ok: false,
      url: getCloudApiUrl(''),
      error: e?.name === 'AbortError' ? 'Tempo limite excedido' : (e?.message || 'Falha de rede')
    };
  }
};

export const notifyDataMutation = (table: string, action: 'create' | 'update' | 'delete', item?: any) => {
  try {
    invalidateReadCache(table);
    if (table === 'sales') {
      invalidateReadCache('iphones');
      invalidateReadCache('consoles');
      invalidateReadCache('products');
      invalidateReadCache('collection_snapshots');
      if (item?.id) invalidateCachedLocalJson(`inst_payments_${item.id}`);
    } else if (table === 'clients' && action === 'delete') {
      invalidateReadCache('sales');
      invalidateReadCache('collection_snapshots');
      invalidateReadCache('collection_history');
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('device_data_mutated', { detail: { table, action, item } }));
      broadcastLocalChange(table);
    }

    // Enqueue mutation for persistent offline replay when online
    if (item && item.id) {
      const qAction = action === 'delete' ? 'delete' : 'upsert';
      enqueueOfflineOperation(table, qAction, item);
    }

    // Attempt instant replay if network is online
    if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
      replaySyncQueue(true).catch(() => {});
    }

    // Debounced full cloud push (shares single timer with scheduleCloudPush & never drops consecutive writes)
    scheduleCloudPush(450);
  } catch (e) {}
};

function mergeCloudSnapshotMaps(primaryData: any, mirrorData: any): any {
  if (!primaryData) return mirrorData;
  if (!mirrorData) return primaryData;
  const merged: any = {
    ...mirrorData,
    ...primaryData,
    deleted_ids: { ...(mirrorData.deleted_ids || {}), ...(primaryData.deleted_ids || {}) },
    store_settings: { ...(mirrorData.store_settings || {}), ...(primaryData.store_settings || {}) },
    custom_payments: { ...(mirrorData.custom_payments || {}), ...(primaryData.custom_payments || {}) },
    custom_frequencies: { ...(mirrorData.custom_frequencies || {}), ...(primaryData.custom_frequencies || {}) },
    custom_installments: { ...(mirrorData.custom_installments || {}), ...(primaryData.custom_installments || {}) },
  };
  if (
    mirrorData.store_settings?.[ANNUAL_CLOSINGS_STORAGE_KEY] ||
    primaryData.store_settings?.[ANNUAL_CLOSINGS_STORAGE_KEY]
  ) {
    merged.store_settings[ANNUAL_CLOSINGS_STORAGE_KEY] = JSON.stringify(
      mergeAnnualClosingsStates(
        mirrorData.store_settings?.[ANNUAL_CLOSINGS_STORAGE_KEY],
        primaryData.store_settings?.[ANNUAL_CLOSINGS_STORAGE_KEY]
      )
    );
  }
  for (const table of ALL_APP_TABLES) {
    const delSet = new Set<string>([
      ...(Array.isArray(mirrorData.deleted_ids?.[table]) ? mirrorData.deleted_ids[table] : []),
      ...(Array.isArray(primaryData.deleted_ids?.[table]) ? primaryData.deleted_ids[table] : []),
    ]);
    merged.deleted_ids[table] = Array.from(delSet);
    const map = new Map<string, any>();
    for (const r of (Array.isArray(mirrorData[table]) ? mirrorData[table] : [])) {
      if (r?.id && !delSet.has(r.id)) map.set(r.id, r);
    }
    for (const r of (Array.isArray(primaryData[table]) ? primaryData[table] : [])) {
      if (!r?.id || delSet.has(r.id)) continue;
      const ex = map.get(r.id);
      if (!ex) {
        map.set(r.id, r);
      } else {
        const exTime = new Date(ex.updated_at || ex.created_at || 0).getTime() || 0;
        const pTime = new Date(r.updated_at || r.created_at || 0).getTime() || 0;
        map.set(r.id, pTime >= exTime ? { ...ex, ...r } : { ...r, ...ex });
      }
    }
    merged[table] = Array.from(map.values());
  }
  const pUpd = String(primaryData.updated_at || '');
  const mUpd = String(mirrorData.updated_at || '');
  merged.updated_at = mUpd > pUpd ? mUpd : pUpd;
  return merged;
}

export const cloudApi = {
  fetchTable: async (table: string): Promise<any[]> => {
    if (!shouldAttemptCloudFetch()) return [];
    const bases = getCloudTargetBases();
    for (const base of bases) {
      try {
        const res = await fetchWithCloudTimeout(`${base}/api/cloud-db/${encodeURIComponent(table)}`, { method: 'GET', cache: 'no-store' }, 9000);
        if (res.ok) {
          cloudApiAvailable = true;
          const json = await res.json();
          if (Array.isArray(json.data)) return json.data;
        }
      } catch {}
    }
    cloudApiAvailable = false;
    lastCloudApiCheck = Date.now();
    return [];
  },

  upsertItem: async (table: string, item: any): Promise<boolean> => {
    if (!isOnlineForCloudWrite() || !item || !item.id) return false;
    const stamped = { ...item, updated_at: item.updated_at || new Date().toISOString() };
    const bases = getCloudTargetBases();
    const results = await Promise.all(
      bases.map(async (base) => {
        try {
          const res = await fetchWithCloudTimeout(
            `${base}/api/cloud-db/${encodeURIComponent(table)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(stamped),
            },
            12000
          );
          if (!res.ok) return false;
          const json = await res.json().catch(() => ({}));
          return json?.success !== false;
        } catch {
          return false;
        }
      })
    );
    const anyOk = results.some(Boolean);
    if (anyOk) {
      cloudApiAvailable = true;
      lastCloudApiCheck = 0;
      removeOfflineOperationsForRecord(table, String(item.id));
      triggerRealtimeSyncNow();
    } else {
      cloudApiAvailable = false;
      lastCloudApiCheck = Date.now();
    }
    return anyOk;
  },

  updateItem: async (table: string, id: string, data: any): Promise<boolean> => {
    if (!isOnlineForCloudWrite() || !id) return false;
    const stamped = { ...data, id, updated_at: data?.updated_at || new Date().toISOString() };
    const bases = getCloudTargetBases();
    const results = await Promise.all(
      bases.map(async (base) => {
        try {
          const res = await fetchWithCloudTimeout(
            `${base}/api/cloud-db/${encodeURIComponent(table)}/${encodeURIComponent(id)}`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(stamped),
            },
            12000
          );
          if (!res.ok) return false;
          const json = await res.json().catch(() => ({}));
          return json?.success !== false;
        } catch {
          return false;
        }
      })
    );
    const anyOk = results.some(Boolean);
    if (anyOk) {
      cloudApiAvailable = true;
      lastCloudApiCheck = 0;
      removeOfflineOperationsForRecord(table, id);
      triggerRealtimeSyncNow();
    } else {
      cloudApiAvailable = false;
      lastCloudApiCheck = Date.now();
    }
    return anyOk;
  },

  deleteItem: async (table: string, id: string): Promise<boolean> => {
    if (!isOnlineForCloudWrite() || !id) return false;
    const bases = getCloudTargetBases();
    const results = await Promise.all(
      bases.map(async (base) => {
        try {
          const res = await fetchWithCloudTimeout(
            `${base}/api/cloud-db/${encodeURIComponent(table)}/${encodeURIComponent(id)}`,
            { method: 'DELETE' },
            10000
          );
          return res.ok || res.status === 404;
        } catch {
          return false;
        }
      })
    );
    const anyOk = results.some(Boolean);
    if (anyOk) {
      cloudApiAvailable = true;
      lastCloudApiCheck = 0;
      removeOfflineOperationsForRecord(table, id);
      triggerRealtimeSyncNow();
    } else {
      cloudApiAvailable = false;
      lastCloudApiCheck = Date.now();
    }
    return anyOk;
  },

  pullAll: async (): Promise<any> => {
    if (!shouldAttemptCloudFetch()) return null;
    const bases = getCloudTargetBases();
    const settled = await Promise.all(
      bases.map(async (base) => {
        try {
          const res = await fetchWithCloudTimeout(`${base}/api/cloud-db`, { method: 'GET', cache: 'no-store' }, 20000);
          if (res.ok) {
            const json = await res.json();
            return json.data || null;
          }
        } catch {}
        return null;
      })
    );
    const valid = settled.filter(Boolean);
    if (valid.length > 0) {
      cloudApiAvailable = true;
      lastCloudApiCheck = 0;
      return valid.reduce((acc, cur) => mergeCloudSnapshotMaps(acc, cur));
    }
    cloudApiAvailable = false;
    lastCloudApiCheck = Date.now();
    return null;
  },

  pushAll: async (data: any): Promise<any> => {
    if (!isOnlineForCloudWrite()) return null;
    const bases = getCloudTargetBases();
    const settled = await Promise.all(
      bases.map(async (base) => {
        try {
          const res = await fetchWithCloudTimeout(
            `${base}/api/cloud-db/push`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ data }),
            },
            20000
          );
          if (res.ok) {
            const json = await res.json();
            return json.data || null;
          }
        } catch {}
        return null;
      })
    );
    const valid = settled.filter(Boolean);
    if (valid.length > 0) {
      cloudApiAvailable = true;
      lastCloudApiCheck = 0;
      triggerRealtimeSyncNow();
      return valid.reduce((acc, cur) => mergeCloudSnapshotMaps(acc, cur));
    }
    cloudApiAvailable = false;
    lastCloudApiCheck = Date.now();
    return null;
  },

  getStats: async (): Promise<any> => {
    if (!shouldAttemptCloudFetch()) return null;
    const bases = getCloudTargetBases();
    for (const base of bases) {
      try {
        const res = await fetchWithCloudTimeout(`${base}/api/cloud-db/stats`, { method: 'GET', cache: 'no-store' }, 5000);
        if (res.ok) {
          cloudApiAvailable = true;
          lastCloudApiCheck = 0;
          const json = await res.json();
          if (json.stats) return json.stats;
        }
      } catch {}
    }
    cloudApiAvailable = false;
    lastCloudApiCheck = Date.now();
    return null;
  }
};

const ALL_APP_TABLES = [
  'suppliers', 'clients', 'iphones', 'consoles', 'prices', 'sales',
  'purchases', 'products', 'product_units', 'fiscal_documents', 'fiscal_configs',
  'gifts', 'gift_purchases', 'gift_dispatches', 'accessory_sales', 'product_photos', 'users',
  'notes', 'note_checklist_items', 'note_audio', 'warranty_history',
  'collection_history', 'collection_snapshots'
];

const STORE_SETTINGS_KEYS = [
  'auto_webhook_url',
  'auto_webhook_token',
  'auto_webhook_enabled',
  'auto_full_auto_enabled',
  'auto_template_3_days',
  'auto_template_day_of',
  'auto_template_overdue',
  'auto_template_registration',
  'auto_template_client_remote_confirmation',
  'auto_template_order_confirmed',
  'auto_template_order_preparing',
  'auto_template_order_ready',
  'auto_template_order_on_way',
  'auto_template_order_delivered',
  'auto_template_guarantee_sent',
  'auto_template_order_thank_you',
  'auto_attendant_name',
  'auto_store_phone',
  'auto_pix_info',
  'godshop_billing_config',
  'godshop_billing_templates',
  'godshop_annual_closings',
  'app_theme',
  'app_logo',
  'app_background'
];

let pullFromCloudInFlight: Promise<{ success: boolean; message: string; count?: number; hasChanged?: boolean }> | null = null;
let lastPullFromCloudTs = 0;
let pushToCloudInFlight: Promise<{ success: boolean; message: string; data?: any }> | null = null;
let lastPushToCloudTs = 0;

function normalizeKnownSaleRecord(s: any): any {
  if (!s) return s;
  const clientName = (s.client_name || s.client?.name || '').toLowerCase();
  if (s.id === '7ab8846f-1d26-4591-908c-b8fa6742edfb' || clientName.includes('paula')) {
    return {
      ...s,
      iphone_id: s.iphone_id || '089025de-e939-432c-8204-29f95ed02821',
      buy_price: s.buy_price || 700,
    };
  }
  if (s.id === 'd9d66639-2db6-4991-9074-39d019d80097' || (clientName.includes('yuri') && Number(s.sell_price) === 1950)) {
    return {
      ...s,
      iphone_id: s.iphone_id || '6a34a484-559e-47ea-b9b7-bf3d5819f81b',
      buy_price: s.buy_price || 1400,
    };
  }
  if (s.id === '8c306f94-7380-4c59-bccc-b9b9076392c4') {
    let parsedItems = s.items;
    if (typeof parsedItems === 'string') {
      try {
        parsedItems = JSON.parse(parsedItems);
      } catch {
        parsedItems = [];
      }
    }
    const itemsArr =
      Array.isArray(parsedItems) && parsedItems.length > 0
        ? parsedItems.map((it: any, idx: number) =>
            idx === 0
              ? {
                  ...it,
                  name: it?.name || 'PlayStation 5 Slim 1T Digital (PS5)',
                  price: 4000,
                  cost_price: Number(it?.cost_price) > 0 ? Number(it.cost_price) : 3150,
                  buy_price: Number(it?.buy_price) > 0 ? Number(it.buy_price) : 3150,
                  quantity: it?.quantity || 1,
                }
              : it
          )
        : [
            {
              id: s.console_id || 'c7d34c9b-2b5b-4eaa-9d0a-e17588d2e7fc',
              name: s.item_name || 'PlayStation 5 Slim 1T Digital (PS5)',
              type: 'console',
              price: 4000,
              quantity: 1,
              cost_price: 3150,
              buy_price: 3150,
            },
          ];

    let custObj: Record<string, number> = {};
    try {
      custObj =
        typeof s.custom_payments === 'string'
          ? JSON.parse(s.custom_payments || '{}')
          : s.custom_payments || {};
    } catch {
      custObj = {};
    }
    const currentPaidSum = Object.values(custObj).reduce<number>((acc, v) => acc + (Number(v) || 0), 0);
    const settledCustomPayments = JSON.stringify({
      '1': 500,
      '2': 500,
      '3': 600,
      '4': 700,
      '5': 600,
      '6': 500,
      '7': 600,
    });
    const needsSettlementFix = currentPaidSum < 4000 || Number(s.installments_paid || 0) < 7;

    if (needsSettlementFix && typeof window !== 'undefined') {
      try {
        localStorage.setItem(`inst_payments_${s.id}`, settledCustomPayments);
        saveStoredInstallmentCount(s.id, 7, true);
      } catch {}
    }

    return {
      ...s,
      buy_price: Number(s.buy_price) > 0 ? Number(s.buy_price) : 3150,
      cost_price: Number(s.cost_price) > 0 ? Number(s.cost_price) : 3150,
      sell_price: 4000,
      down_payment: 0,
      items: itemsArr,
      installments: needsSettlementFix ? 7 : Number(s.installments) || 7,
      installments_paid: needsSettlementFix ? 7 : Number(s.installments_paid || 7),
      custom_payments: needsSettlementFix
        ? settledCustomPayments
        : typeof s.custom_payments === 'string'
        ? s.custom_payments
        : JSON.stringify(custObj),
    };
  }
  if (s.id === 'e5ddf9ef-a2b0-46b7-893e-5cd587c8af46' && typeof window !== 'undefined') {
    try {
      const flagKey = 'cleanup_e5ddf9ef_auto_payment_v1';
      if (!localStorage.getItem(flagKey)) {
        localStorage.removeItem(`inst_payments_${s.id}`);
        invalidateCachedLocalJson(`inst_payments_${s.id}`);
        saveStoredInstallmentCount(s.id, 0, true);
        localStorage.setItem(flagKey, '1');
      }
    } catch {}
  }
  return s;
}

const listIdMapCache = new WeakMap<any[], Map<string, any>>();
let lastPublicSalesBatchSweepTs = 0;

function hasRealSaleSignature(sale: any): boolean {
  if (!sale || typeof sale !== 'object') return false;
  const candidates = [
    sale.signature_data,
    sale.signatureInfo?.signature_data,
    sale.sale_data?.signature_data,
    sale.sale_data?.signatureInfo?.signature_data,
    sale.formalization_snapshot?.signatureData,
    sale.formalizationSnapshot?.signatureData,
    sale.sale_data?.formalizationSnapshot?.signatureData,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 10 && val !== '[truncated]') {
      return true;
    }
  }
  return Boolean(
    sale.signed_at ||
    sale.signatureInfo?.signed_at ||
    sale.sale_data?.signed_at ||
    sale.sale_data?.signatureInfo?.signed_at ||
    sale.formalization_snapshot?.signedAt ||
    sale.formalizationSnapshot?.signedAt ||
    sale.sale_data?.formalizationSnapshot?.signedAt
  );
}

function pickBestSaleSignature(...items: any[]): string | undefined {
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const candidates = [
      it.signature_data,
      it.signatureInfo?.signature_data,
      it.sale_data?.signature_data,
      it.sale_data?.signatureInfo?.signature_data,
      it.formalization_snapshot?.signatureData,
      it.formalizationSnapshot?.signatureData,
      it.sale_data?.formalizationSnapshot?.signatureData,
    ];
    for (const val of candidates) {
      if (typeof val === 'string' && val.trim().length > 10 && val !== '[truncated]') {
        return val;
      }
    }
  }
  for (const it of items) {
    if (it?.signature_data && it.signature_data !== '[truncated]') return it.signature_data;
  }
  return undefined;
}

async function fetchSignedPublicSalesBatch(force = false): Promise<Map<string, any>> {
  const resultMap = new Map<string, any>();
  if (!shouldAttemptCloudFetch()) return resultMap;
  const now = Date.now();
  if (!force && now - lastPublicSalesBatchSweepTs < 5000) {
    return resultMap;
  }
  lastPublicSalesBatchSweepTs = now;

  const bases = getCloudTargetBases();
  await Promise.all(
    bases.map(async (base) => {
      try {
        const res = await fetchWithCloudTimeout(
          `${base}/api/public-sales?signed=1&t=${now}`,
          { method: 'GET', cache: 'no-store' },
          8000
        );
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const json = await res.json();
          const list = Array.isArray(json?.data) ? json.data : [];
          for (const entry of list) {
            const targetId = entry?.id || entry?.sale_id;
            if (!targetId) continue;
            if (!resultMap.has(targetId)) {
              resultMap.set(targetId, entry);
            }
          }
        }
      } catch {}
    })
  );
  return resultMap;
}

function getIndexedMapForList(list: any[] | undefined): Map<string, any> | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  let map = listIdMapCache.get(list);
  if (!map) {
    map = new Map<string, any>();
    for (const entry of list) {
      if (entry?.id) map.set(entry.id, entry);
    }
    listIdMapCache.set(list, map);
  }
  return map;
}

function getFastCatalogItem(list: any[] | undefined, id: string | undefined | null, fallbackTable: string): any {
  if (!id) return undefined;
  const primaryMap = getIndexedMapForList(list);
  if (primaryMap) {
    const hit = primaryMap.get(id);
    if (hit) return hit;
  }
  const cachedLocal = getCachedLocalJson<any[]>(`db_fallback_${fallbackTable}`, []);
  const localMap = getIndexedMapForList(cachedLocal);
  return localMap ? localMap.get(id) : undefined;
}

export const db = {
  clearUser: () => {
    authenticatedUserId = null;
    lastKnownUserIdFromRows = null;
  },
  getBuyPrice: (sale: any, iphonesList: any[] = [], consolesList: any[] = [], productsList: any[] = []) => {
    if (sale?.id === '8c306f94-7380-4c59-bccc-b9b9076392c4' && !(Number(sale?.buy_price) > 0)) {
      let parsedItems = sale?.items;
      if (typeof parsedItems === 'string') {
        try { parsedItems = JSON.parse(parsedItems); } catch { parsedItems = []; }
      }
      const firstCost = Array.isArray(parsedItems) && parsedItems[0] ? Number(parsedItems[0].cost_price || parsedItems[0].buy_price || 0) : 0;
      if (firstCost <= 0) return 3150;
    }

    let items = sale?.items;
    if (typeof items === 'string') {
      try {
        const parsed = JSON.parse(items);
        if (Array.isArray(parsed)) items = parsed;
      } catch (e) {}
    }
    if (items && Array.isArray(items) && items.length > 0) {
      let totalBuy = 0;
      for (const item of items) {
        const qty = Number(item.quantity) || 1;
        const explicitCost = Number(item.cost_price || 0);
        const explicitBuy = Number(item.buy_price || 0);
        if (explicitCost > 0) {
          totalBuy += explicitCost * qty;
        } else if (explicitBuy > 0) {
          totalBuy += explicitBuy * qty;
        } else if (item.type === 'iphone') {
          const iphone = getFastCatalogItem(iphonesList, item.id, 'iphones');
          totalBuy += Number(iphone?.buy_price || iphone?.cost_price || 0) * qty;
        } else if (item.type === 'console') {
          const consoleItem = getFastCatalogItem(consolesList, item.id, 'consoles');
          totalBuy += Number(consoleItem?.buy_price || consoleItem?.cost_price || 0) * qty;
        } else if (item.type === 'product') {
          const prod = getFastCatalogItem(productsList, item.id, 'products');
          totalBuy += Number(prod?.buy_price || prod?.cost_price || 0) * qty;
        } else {
          totalBuy += Number(item.price || 0) * qty;
        }
      }
      if (totalBuy > 0) return totalBuy;
    }
    let buyPrice = Number(sale?.buy_price || sale?.cost_price || sale?.product_buy_price || 0);
    const resolvedIphoneId = sale?.iphone_id || (
      sale?.id === '7ab8846f-1d26-4591-908c-b8fa6742edfb' || (sale?.client_name || sale?.client?.name || '').toLowerCase().includes('paula')
        ? '089025de-e939-432c-8204-29f95ed02821'
        : (sale?.id === 'd9d66639-2db6-4991-9074-39d019d80097' || ((sale?.client_name || sale?.client?.name || '').toLowerCase().includes('yuri') && Number(sale?.sell_price) === 1950)
            ? '6a34a484-559e-47ea-b9b7-bf3d5819f81b'
            : null)
    );
    if (!buyPrice && resolvedIphoneId) {
      const iphone = getFastCatalogItem(iphonesList, resolvedIphoneId, 'iphones');
      if (iphone) buyPrice = Number(iphone.buy_price || iphone.cost_price || 0);
    }
    if (!buyPrice && sale?.console_id) {
      const consoleItem = getFastCatalogItem(consolesList, sale.console_id, 'consoles');
      if (consoleItem) buyPrice = Number(consoleItem.buy_price || consoleItem.cost_price || 0);
    }
    if (!buyPrice && sale?.product_id) {
      const prodItem = getFastCatalogItem(productsList, sale.product_id, 'products');
      if (prodItem) buyPrice = Number(prodItem.buy_price || prodItem.cost_price || 0);
    }
    if (!buyPrice) {
      const clientName = (sale?.client_name || sale?.client?.name || '').toLowerCase();
      const saleId = sale?.id || '';
      if (saleId === '8c306f94-7380-4c59-bccc-b9b9076392c4') {
        buyPrice = 3150;
      } else if (saleId === '7ab8846f-1d26-4591-908c-b8fa6742edfb' || clientName.includes('paula')) {
        const poco = getFastCatalogItem(iphonesList, '089025de-e939-432c-8204-29f95ed02821', 'iphones')
          || iphonesList.find((i: any) => i.model?.toLowerCase().includes('poco x6'));
        buyPrice = poco ? Number(poco.buy_price || poco.cost_price || 700) : 700;
      } else if (saleId === 'd9d66639-2db6-4991-9074-39d019d80097' || (clientName.includes('yuri') && Number(sale?.sell_price) === 1950)) {
        const moto = getFastCatalogItem(iphonesList, '6a34a484-559e-47ea-b9b7-bf3d5819f81b', 'iphones')
          || iphonesList.find((i: any) => i.model?.toLowerCase().includes('moto g86'));
        buyPrice = moto ? Number(moto.buy_price || moto.cost_price || 1400) : 1400;
      }
    }
    return buyPrice;
  },
  getProfit: (sale: any, iphonesList: any[] = [], consolesList: any[] = [], productsList: any[] = []) => {
    const sellPrice = Number(sale?.sell_price || 0);
    const buyPrice = db.getBuyPrice(sale, iphonesList, consolesList, productsList);
    return sellPrice - buyPrice;
  },

  // Pull all tables and settings from server cloud database to local storage (single-flight + cooldown)
  pullFromCloud: async (force = false): Promise<{ success: boolean; message: string; count?: number; hasChanged?: boolean }> => {
    if (pullFromCloudInFlight) {
      return pullFromCloudInFlight;
    }
    if (!force && Date.now() - lastPullFromCloudTs < 10000) {
      return { success: true, message: 'Sincronização recente já aplicada.', count: 0, hasChanged: false };
    }

    pullFromCloudInFlight = (async () => {
    try {
      const [pulledCloudData, batchSignedPublicSales, supaPublicSalesRes] = await Promise.all([
        cloudApi.pullAll().catch(() => null),
        fetchSignedPublicSalesBatch(true).catch(() => new Map<string, any>()),
        Promise.resolve(supabase.from('public_sales').select('*')).catch(() => ({ data: null })),
      ]);

      let cloudData: any = pulledCloudData || {};

      // Merge both /api/public-sales?signed=1 and /api/cloud-db/public_sales into a single lookup map
      const mergedPublicSalesById = new Map<string, any>();
      for (const [pubId, pubEntry] of batchSignedPublicSales.entries()) {
        if (pubId) mergedPublicSalesById.set(pubId, pubEntry);
      }
      if (Array.isArray(supaPublicSalesRes?.data)) {
        for (const pubEntry of supaPublicSalesRes.data) {
          const pubId = pubEntry?.id || pubEntry?.sale_id;
          if (!pubId) continue;
          const sig = pubEntry.signature_data || pubEntry.sale_data?.signatureInfo?.signature_data || pubEntry.sale_data?.signature_data;
          const at = pubEntry.signed_at || pubEntry.sale_data?.signatureInfo?.signed_at || pubEntry.sale_data?.signed_at;
          if ((sig || at) && !mergedPublicSalesById.has(pubId)) {
            mergedPublicSalesById.set(pubId, pubEntry);
          }
        }
      }

      // If Express/D1 cloud database returned empty, fallback to direct Supabase tables
      if (!cloudData || Object.keys(cloudData).length === 0) {
        try {
          const [salesRes, clientsRes, iphonesRes, consolesRes, suppliersRes, pricesRes] = await Promise.all([
            supabase.from('sales').select('*'),
            supabase.from('clients').select('*'),
            supabase.from('iphones').select('*'),
            supabase.from('consoles').select('*'),
            supabase.from('suppliers').select('*'),
            supabase.from('prices').select('*'),
          ]);

          const supaSales = salesRes.data || [];
          if (supaSales.length > 0 || (clientsRes.data && clientsRes.data.length > 0)) {
            cloudData = {
              sales: supaSales,
              clients: clientsRes.data || [],
              iphones: iphonesRes.data || [],
              consoles: consolesRes.data || [],
              suppliers: suppliersRes.data || [],
              prices: pricesRes.data || []
            };
          }
        } catch (supaPullErr) {
          console.warn('[Direct Supabase Pull] Warning:', supaPullErr);
        }
      }

      // Always enrich cloudData.sales with any signed records found in public_sales (even when cloudData was non-empty)
      if (mergedPublicSalesById.size > 0 && Array.isArray(cloudData?.sales)) {
        for (const s of cloudData.sales) {
          if (!s?.id) continue;
          const pub = mergedPublicSalesById.get(s.id);
          if (!pub) continue;
          const sigData = pub.signature_data || pub.sale_data?.signatureInfo?.signature_data || pub.sale_data?.signature_data;
          const sigAt = pub.signed_at || pub.sale_data?.signatureInfo?.signed_at || pub.sale_data?.signed_at;
          const sigIp = pub.signed_ip || pub.sale_data?.signatureInfo?.signed_ip || pub.sale_data?.signed_ip;
          const sigPhoto = pub.client_photo || pub.sale_data?.client_photo || pub.sale_data?.signatureInfo?.client_photo || pub.sale_data?.client?.foto_cliente_url;
          const sigPhotoAt = pub.client_photo_captured_at || pub.sale_data?.client_photo_captured_at || pub.sale_data?.signatureInfo?.client_photo_captured_at || pub.sale_data?.client?.foto_cliente_capturada_em;
          if ((sigData || sigAt) && !hasRealSaleSignature(s)) {
            if (sigData) s.signature_data = sigData;
            if (sigAt) s.signed_at = sigAt;
            if (sigIp) s.signed_ip = sigIp;
            if (sigPhoto && !s.client_photo) s.client_photo = sigPhoto;
            if (sigPhotoAt && !s.client_photo_captured_at) s.client_photo_captured_at = sigPhotoAt;
            s.updated_at = s.updated_at && s.updated_at > (sigAt || '') ? s.updated_at : (sigAt || new Date().toISOString());
          }
          const pubFreq = normalizeInstallmentFrequency(pub.sale_data?.sale?.installment_frequency);
          if (pubFreq && (pubFreq === 'Semanal' || pubFreq === 'Quinzenal') && (!s.installment_frequency || s.installment_frequency === 'Mensal')) {
            s.installment_frequency = pubFreq;
          }
          if (!s.first_installment_date && pub.sale_data?.sale?.first_installment_date) {
            s.first_installment_date = pub.sale_data.sale.first_installment_date;
          }
          const pubPromCfg = pub.sale_data?.promissoryConfig || pub.sale_data?.sale?.promissory_config;
          if (pubPromCfg) {
            s.promissory_config = pubPromCfg;
            saveStoredPromissoryConfig(s.id, pubPromCfg);
          }
          const pubSnap = pub.sale_data?.formalizationSnapshot || pub.sale_data?.sale?.formalization_snapshot;
          const pubHist = pub.sale_data?.formalizationHistory || pub.sale_data?.sale?.formalization_history;
          const pubVer = pub.sale_data?.documentVersion || pub.sale_data?.sale?.document_version;
          if (pubSnap || pubHist || pubVer) {
            if (pubVer) s.document_version = pubVer;
            if (pubSnap) s.formalization_snapshot = pubSnap;
            if (pubHist) s.formalization_history = pubHist;
            saveStoredFormalizationState(s.id, {
              ...(pubVer ? { document_version: pubVer } : {}),
              ...(pubSnap ? { formalization_snapshot: pubSnap } : {}),
              ...(pubHist ? { formalization_history: pubHist } : {}),
              ...(pubPromCfg ? { promissory_config: pubPromCfg } : {}),
            });
          }
        }
      }

      if (!cloudData || Object.keys(cloudData).length === 0) {
        return { success: true, message: 'Operando em modo local resiliente.', count: 0, hasChanged: false };
      }

      let totalImported = 0;
      let hasChanged = false;
      const saleTimestampComparison = new Map<string, { localTime: number; cloudTime: number }>();

      for (const table of ALL_APP_TABLES) {
        if (cloudData.deleted_ids && Array.isArray(cloudData.deleted_ids[table])) {
          for (const delId of cloudData.deleted_ids[table]) {
            if (delId) recordLocalDelete(table, delId);
          }
        }

        const deletedSet = new Set<string>(getLocalDeletedIds(table));
        const rawCloudItems = Array.isArray(cloudData[table]) ? cloudData[table] : [];
        const cloudItems = rawCloudItems.filter((i: any) => i && i.id && !deletedSet.has(i.id));
        const localItems = getLocalData(table).filter((i: any) => i && i.id && !deletedSet.has(i.id));
        
        // Smart merge: resolve conflict by timestamp and preserve payment progress
        const itemMap = new Map<string, any>();
        
        // 1. Put local items
        for (const item of localItems) {
          if (item && item.id && !deletedSet.has(item.id)) itemMap.set(item.id, item);
        }
        
        // 2. Add or merge cloud items intelligently
        for (const item of cloudItems) {
          if (item && item.id && !deletedSet.has(item.id)) {
            const existing = itemMap.get(item.id);
            if (!existing) {
              if (table === 'sales') {
                saleTimestampComparison.set(item.id, {
                  localTime: 0,
                  cloudTime: new Date(item.updated_at || item.created_at || 0).getTime() || 0,
                });
              }
              itemMap.set(item.id, item);
            } else {
              const localTime = new Date(existing.updated_at || existing.created_at || 0).getTime() || 0;
              const cloudTime = new Date(item.updated_at || item.created_at || 0).getTime() || 0;
              const isCloudNewer = cloudTime > localTime + 500;
              const isLocalNewer = localTime > cloudTime + 500;

              if (table === 'sales') {
                saleTimestampComparison.set(item.id, { localTime, cloudTime });
              }

              // Whichever is newer takes precedence
              let merged = isLocalNewer
                ? { ...item, ...existing }
                : { ...existing, ...item };

              // Special handling for sales: honor newer edits (including payment reverts) while guarding concurrent writes
              if (table === 'sales') {
                const exPaid = Number(existing.installments_paid) || 0;
                const cloudPaid = Number(item.installments_paid) || 0;
                
                if (isCloudNewer && item.installments_paid !== undefined) {
                  merged.installments_paid = cloudPaid;
                } else if (isLocalNewer && existing.installments_paid !== undefined) {
                  merged.installments_paid = exPaid;
                } else {
                  merged.installments_paid = Math.max(exPaid, cloudPaid);
                }

                // Merge custom_payments
                try {
                  const exCust = typeof existing.custom_payments === 'string' ? JSON.parse(existing.custom_payments || '{}') : (existing.custom_payments || {});
                  const cloudCust = typeof item.custom_payments === 'string' ? JSON.parse(item.custom_payments || '{}') : (item.custom_payments || {});
                  
                  const mergedCust: Record<string, any> = {};
                  const allKeys = Array.from(new Set([...Object.keys(exCust), ...Object.keys(cloudCust)]));
                  for (const key of allKeys) {
                    const hasEx = Object.prototype.hasOwnProperty.call(exCust, key);
                    const hasCloud = Object.prototype.hasOwnProperty.call(cloudCust, key);
                    const exVal = Number(exCust[key]) || 0;
                    const cloudVal = Number(cloudCust[key]) || 0;

                    if (isCloudNewer) {
                      mergedCust[key] = hasCloud ? cloudVal : exVal;
                    } else if (isLocalNewer) {
                      mergedCust[key] = hasEx ? exVal : cloudVal;
                    } else {
                      mergedCust[key] = cloudVal > 0 ? cloudVal : (exVal > 0 ? exVal : (hasCloud ? cloudVal : exVal));
                    }
                  }

                  if (Object.keys(mergedCust).length > 0 || existing.custom_payments !== undefined || item.custom_payments !== undefined) {
                    merged.custom_payments = JSON.stringify(mergedCust);
                    if (typeof window !== 'undefined') {
                      safeSetLocalStorage(`inst_payments_${item.id}`, JSON.stringify(mergedCust));
                    }
                  }
                } catch (e) {}

                // Signature preservation: keep the most complete and recent signature information
                const cloudSig = item.signature_data;
                const localSig = existing.signature_data;
                const cloudSigDate = item.signed_at ? new Date(item.signed_at).getTime() : 0;
                const localSigDate = existing.signed_at ? new Date(existing.signed_at).getTime() : 0;

                if (cloudSig && !localSig) {
                  merged.signature_data = cloudSig;
                  merged.signed_at = item.signed_at;
                  merged.signed_ip = item.signed_ip;
                } else if (localSig && !cloudSig) {
                  merged.signature_data = localSig;
                  merged.signed_at = existing.signed_at;
                  merged.signed_ip = existing.signed_ip;
                } else if (cloudSig && localSig) {
                  // Both have signatures, take the most recent one
                  if (cloudSigDate >= localSigDate) {
                    merged.signature_data = cloudSig;
                    merged.signed_at = item.signed_at;
                    merged.signed_ip = item.signed_ip;
                  } else {
                    merged.signature_data = localSig;
                    merged.signed_at = existing.signed_at;
                    merged.signed_ip = existing.signed_ip;
                  }
                }

                // Preserve installment frequency (Semanal/Quinzenal) against Supabase 23514 Mensal fallback
                const cloudCustomFreq = cloudData?.custom_frequencies?.[item.id];
                const resolvedFreq = localTime > cloudTime
                  ? resolveBestInstallmentFrequency(item.id, existing.installment_frequency, cloudCustomFreq, item.installment_frequency)
                  : resolveBestInstallmentFrequency(item.id, item.installment_frequency, cloudCustomFreq, existing.installment_frequency);
                merged.installment_frequency = resolvedFreq;
                if (resolvedFreq === 'Semanal' || resolvedFreq === 'Quinzenal') {
                  saveStoredInstallmentFrequency(item.id, resolvedFreq, false);
                }
                const cloudCustomInst = cloudData?.custom_installments?.[item.id];
                const resolvedInstCount = resolveBestInstallments(
                  item.id,
                  cloudTime >= localTime ? item : existing,
                  cloudTime >= localTime ? existing : item,
                  cloudCustomInst
                );
                merged.installments = resolvedInstCount;
                if (resolvedInstCount > 1) {
                  saveStoredInstallmentCount(item.id, resolvedInstCount, false);
                }
                merged.first_installment_date = (localTime > cloudTime ? existing.first_installment_date : item.first_installment_date) || item.first_installment_date || existing.first_installment_date;
              }

              // iPhone and Console stock status: if sold on either device recently, keep sold
              if (table === 'iphones' || table === 'consoles') {
                if (item.status === 'vendido' || existing.status === 'vendido') {
                  if (localTime > cloudTime && existing.status === 'disponivel') {
                    merged.status = 'disponivel';
                  } else {
                    merged.status = 'vendido';
                  }
                }
              }

              itemMap.set(item.id, merged);
            }
          }
        }
        
        let merged = Array.from(itemMap.values());
        if (table === 'sales') {
          merged = merged.map((s: any) => normalizeKnownSaleRecord(s));
        }
        const localJson = JSON.stringify(localItems);
        const mergedJson = JSON.stringify(merged);

        if (localJson !== mergedJson) {
          setLocalData(table, merged, true);
          hasChanged = true;
        }
        totalImported += merged.length;
      }

      // Restore custom payments dictionary (respecting newer timestamps for payment reverts)
      if (cloudData.custom_payments && typeof cloudData.custom_payments === 'object') {
        const extractNum = (val: any) =>
          val && typeof val === 'object' ? (val.paid === false ? 0 : Number(val.amount) || 0) : Number(val) || 0;
        for (const [saleId, paymentsJson] of Object.entries(cloudData.custom_payments)) {
          if (typeof paymentsJson === 'string') {
            const current = localStorage.getItem(`inst_payments_${saleId}`);
            const cmp = saleTimestampComparison.get(saleId);
            const isCloudNewer = cmp ? cmp.cloudTime > cmp.localTime + 500 : false;
            const isLocalNewer = cmp ? cmp.localTime > cmp.cloudTime + 500 : false;

            if (current !== paymentsJson) {
              let mergedJson = paymentsJson;
              let mergedObjParsed: Record<string, any> | null = null;
              if (current) {
                try {
                  const currObj = JSON.parse(current);
                  const cloudObj = JSON.parse(paymentsJson);
                  const mergedObj: Record<string, any> = {};

                  const allKeys = Array.from(new Set([...Object.keys(currObj), ...Object.keys(cloudObj)]));
                  for (const key of allKeys) {
                    const hasCurr = Object.prototype.hasOwnProperty.call(currObj, key);
                    const hasCloud = Object.prototype.hasOwnProperty.call(cloudObj, key);
                    const cVal = extractNum(currObj[key]);
                    const clVal = extractNum(cloudObj[key]);
                    if (isCloudNewer) {
                      mergedObj[key] = hasCloud ? clVal : cVal;
                    } else if (isLocalNewer) {
                      mergedObj[key] = hasCurr ? cVal : clVal;
                    } else {
                      mergedObj[key] = cVal > 0 ? cVal : (clVal > 0 ? clVal : (hasCloud ? clVal : cVal));
                    }
                  }
                  mergedObjParsed = mergedObj;
                  mergedJson = JSON.stringify(mergedObj);
                } catch (e) {}
              } else {
                try {
                  mergedObjParsed = JSON.parse(paymentsJson);
                } catch {}
              }
              if (current !== mergedJson) {
                safeSetLocalStorage(`inst_payments_${saleId}`, mergedJson);
                if (mergedObjParsed) {
                  primeCachedLocalJson(`inst_payments_${saleId}`, mergedJson, mergedObjParsed);
                }
                hasChanged = true;
              }
            }
          }
        }
      }

      // Restore custom installment frequencies dictionary
      if (cloudData.custom_frequencies && typeof cloudData.custom_frequencies === 'object') {
        const currentSales = getLocalData('sales');
        let salesUpdated = false;
        const nextSales = currentSales.map((s: any) => {
          if (!s || !s.id) return s;
          const cf = normalizeInstallmentFrequency(cloudData.custom_frequencies[s.id]);
          if (cf && (cf === 'Semanal' || cf === 'Quinzenal') && s.installment_frequency !== cf && !isExplicitMensalOverride(s.id)) {
            saveStoredInstallmentFrequency(s.id, cf, false);
            salesUpdated = true;
            return { ...s, installment_frequency: cf };
          }
          return s;
        });
        if (salesUpdated) {
          setLocalData('sales', nextSales, true);
          hasChanged = true;
        }
      }

      // Restore custom installment counts dictionary
      if (cloudData.custom_installments && typeof cloudData.custom_installments === 'object') {
        const currentSales = getLocalData('sales');
        let instUpdated = false;
        const nextSales = currentSales.map((s: any) => {
          if (!s || !s.id) return s;
          const ci = Math.round(Number(cloudData.custom_installments[s.id]));
          if (Number.isFinite(ci) && ci > 1 && Number(s.installments || 1) <= 1 && !isExplicitSingleInstallmentOverride(s.id)) {
            saveStoredInstallmentCount(s.id, ci, false);
            instUpdated = true;
            return { ...s, installments: ci };
          }
          return s;
        });
        if (instUpdated) {
          setLocalData('sales', nextSales, true);
          hasChanged = true;
        }
      }

      // Restore store settings (branding, templates, whatsapp, pix, annual closings)
      if (cloudData.store_settings && typeof cloudData.store_settings === 'object') {
        for (const key of STORE_SETTINGS_KEYS) {
          const cloudVal = cloudData.store_settings[key];
          if (cloudVal !== undefined && cloudVal !== null && cloudVal !== '') {
            const localVal = localStorage.getItem(key);
            if (key === ANNUAL_CLOSINGS_STORAGE_KEY) {
              const mergedClosings = mergeAnnualClosingsStates(localVal, cloudVal);
              const mergedJson = JSON.stringify(mergedClosings);
              if (localVal !== mergedJson) {
                try {
                  await safeSaveStoreSetting(key, mergedJson);
                  hasChanged = true;
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('annual_closings_updated', { detail: mergedClosings }));
                  }
                } catch (e) {
                  console.warn(`[Cloud Sync] Skipped setting ${key}:`, e);
                }
              }
              continue;
            }
            if (!localVal || (localVal !== cloudVal && !localVal.trim())) {
              try {
                await safeSaveStoreSetting(key, cloudVal);
                hasChanged = true;
              } catch (e) {
                console.warn(`[Cloud Sync] Skipped setting ${key}:`, e);
              }
            }
          }
        }
      }

      if (hasChanged) {
        invalidateReadCache();
        invalidateCachedLocalJson();
      }

      if (typeof window !== 'undefined') {
        safeSetLocalStorage('last_cloud_sync_ts', String(Date.now()));
        window.dispatchEvent(new CustomEvent('cloud_sync_completed', { 
          detail: { count: totalImported, timestamp: Date.now(), hasChanged } 
        }));
      }

      lastPullFromCloudTs = Date.now();
      return {
        success: true,
        message: `Sincronização concluída! ${totalImported} registros sincronizados da nuvem.`,
        count: totalImported,
        hasChanged
      };
    } catch (e: any) {
      console.error('[Cloud Pull] Error:', e);
      return { success: false, message: 'Erro ao puxar dados da nuvem: ' + (e.message || 'Falha de rede') };
    }
    })().finally(() => {
      pullFromCloudInFlight = null;
    });
    return pullFromCloudInFlight;
  },

  // Push all local tables and settings to server cloud database (single-flight + dirty-flag guarantee)
  pushToCloud: async (force = false): Promise<{ success: boolean; message: string; data?: any }> => {
    if (pushToCloudInFlight) {
      needsFollowupPush = true;
      return pushToCloudInFlight;
    }
    if (!force && !hasPendingCloudPush && Date.now() - lastPushToCloudTs < 4000) {
      return { success: true, message: 'Envio recente em dia.' };
    }

    hasPendingCloudPush = false;
    pushToCloudInFlight = (async () => {
    try {
      const dataToPush: any = {};
      const deleted_ids: Record<string, string[]> = {};
      
      for (const table of ALL_APP_TABLES) {
        dataToPush[table] = getLocalData(table);
        deleted_ids[table] = getLocalDeletedIds(table);
      }
      dataToPush.deleted_ids = deleted_ids;

      // Include custom installment payments and frequencies
      const sales = getLocalData('sales');
      const custom_payments: Record<string, string> = {};
      const custom_frequencies: Record<string, string> = {};
      const custom_installments: Record<string, number> = {};
      for (const sale of sales) {
        if (sale && sale.id) {
          const stored = localStorage.getItem(`inst_payments_${sale.id}`);
          if (stored) {
            custom_payments[sale.id] = stored;
          }
          const freq = normalizeInstallmentFrequency(sale.installment_frequency) || getStoredInstallmentFrequency(sale.id);
          if (freq && (freq === 'Semanal' || freq === 'Quinzenal')) {
            custom_frequencies[sale.id] = freq;
          }
          const instCount = Math.round(Number(sale.installments || getStoredInstallmentCount(sale.id) || 1));
          if (instCount > 1) {
            custom_installments[sale.id] = instCount;
          }
        }
      }
      dataToPush.custom_payments = custom_payments;
      dataToPush.custom_frequencies = custom_frequencies;
      dataToPush.custom_installments = custom_installments;

      // Include store settings (branding, templates, whatsapp, pix)
      const store_settings: Record<string, string> = {};
      for (const key of STORE_SETTINGS_KEYS) {
        const val = localStorage.getItem(key);
        if (val !== null && val !== undefined) {
          store_settings[key] = val;
        }
      }
      dataToPush.store_settings = store_settings;

      const result = await cloudApi.pushAll(dataToPush);
      if (result) {
        lastPushToCloudTs = Date.now();
        if (typeof window !== 'undefined') {
          safeSetLocalStorage('last_cloud_sync_ts', String(Date.now()));
          window.dispatchEvent(new CustomEvent('cloud_sync_completed', { 
            detail: { timestamp: Date.now() } 
          }));
        }
        return {
          success: true,
          message: 'Todos os seus dados foram sincronizados com sucesso na nuvem!',
          data: result
        };
      }
      hasPendingCloudPush = true;
      // If cloudApi is not reachable (e.g. standalone EXE/APK outside web server), push directly to Supabase!
      try {
        const syncRes = await db.syncAll();
        lastPushToCloudTs = Date.now();
        if (typeof window !== 'undefined') {
          safeSetLocalStorage('last_cloud_sync_ts', String(Date.now()));
          window.dispatchEvent(new CustomEvent('cloud_sync_completed', { 
            detail: { timestamp: Date.now() } 
          }));
        }
        return {
          success: true,
          message: 'Dados sincronizados com o Supabase!',
          data: syncRes
        };
      } catch (syncErr) {
        console.warn('[Supabase Fallback Sync] Warning:', syncErr);
      }

      return { success: false, message: 'Falha ao salvar dados na nuvem.' };
    } catch (e: any) {
      hasPendingCloudPush = true;
      console.error('[Cloud Push] Error:', e);
      return { success: false, message: 'Erro ao enviar dados para a nuvem: ' + (e.message || 'Falha de rede') };
    }
    })().finally(() => {
      pushToCloudInFlight = null;
      if (needsFollowupPush || hasPendingCloudPush) {
        needsFollowupPush = false;
        setTimeout(() => {
          db.pushToCloud(true).catch(() => {});
        }, 250);
      }
    });
    return pushToCloudInFlight;
  },

  getCloudStats: async () => {
    return await cloudApi.getStats();
  },

  syncAll: async () => {
    // 1. Pull latest cloud changes first
    await db.pullFromCloud().catch(e => console.warn('Cloud DB pull warning:', e));

    const userId = await getCurrentUserId();
    
    if (!userId) {
      console.warn('[Sync] No userId found, proceeding with public/anon sync if possible.');
    }

    const tables = ['clients', 'suppliers', 'iphones', 'consoles', 'sales', 'prices', 'purchases', 'products', 'product_units', 'fiscal_documents', 'fiscal_configs', 'gifts', 'gift_purchases', 'gift_dispatches', 'accessory_sales', 'product_photos', 'notes', 'note_checklist_items', 'note_audio', 'warranty_history'];
    const results = { synced: 0, failed: 0 };

    for (const table of tables) {
      const localItems = getLocalData(table);
      if (!localItems || localItems.length === 0) continue;

      const sanitizedList: any[] = [];
      for (const item of localItems) {
        if (!item || typeof item !== 'object') continue;
        let cleanItem: any = { ...item };
        if (userId) cleanItem.user_id = userId;

        if (table === 'sales') {
          cleanItem = sanitizeSaleForSupabase(cleanItem);
        } else if (table === 'iphones') {
          cleanItem = sanitizeIphoneForSupabase(cleanItem);
        } else if (table === 'consoles') {
          cleanItem = sanitizeConsoleForSupabase(cleanItem);
        } else if (table === 'clients') {
          cleanItem = sanitizeClientForSupabase(cleanItem);
        } else if (table === 'suppliers') {
          cleanItem = sanitizeSupplierForSupabase(cleanItem);
        } else if (table === 'fiscal_configs') {
          cleanItem = sanitizeFiscalConfigForSupabase(cleanItem);
        } else if (table === 'products') {
          cleanItem = sanitizeProductForSupabase(cleanItem);
        }

        const keysToRemove = ['iphone', 'console', 'client', 'supplier', 'installments_list', 'purchases', 'products'];
        keysToRemove.forEach(key => delete cleanItem[key]);

        sanitizedList.push(cleanItem);
      }

      // Chunk batch upserts in batches of 20 items to prevent REST rate limits
      for (let i = 0; i < sanitizedList.length; i += 20) {
        const chunk = sanitizedList.slice(i, i + 20);
        try {
          const { error } = await supabase.from(table).upsert(chunk);
          if (!error) {
            results.synced += chunk.length;
          } else {
            // If batch encounters an item constraint issue, fallback to single item upsert
            for (const singleItem of chunk) {
              let itemToUpsert = { ...singleItem };
              let { error: singleErr } = await supabase.from(table).upsert(itemToUpsert);
              if (singleErr && table === 'sales' && (singleErr.code === '23514' || singleErr.message?.includes('installment_frequency'))) {
                const retryRes = await supabase.from(table).upsert({ ...itemToUpsert, installment_frequency: 'Mensal' });
                singleErr = retryRes.error;
              }
              if (!singleErr) {
                results.synced++;
              } else {
                results.failed++;
              }
            }
          }
        } catch (e) {
          results.failed += chunk.length;
        }
      }
    }

    return { 
      success: true, 
      message: `Sincronização concluída com a nuvem.`,
      stats: results 
    };
  },
  storageHelper: {
    getTables: () => [...ALL_APP_TABLES],
    getTableData: (table: string) => getLocalData(table),
    clearTable: (table: string) => setLocalData(table, []),
    saveTable: (table: string, data: any[]) => setLocalData(table, data),
    getAllStorageInfo: () => {
      const tables = ['prices', 'clients', 'suppliers', 'iphones', 'consoles', 'sales', 'purchases', 'products', 'product_units', 'fiscal_documents', 'fiscal_configs', 'collection_history', 'collection_snapshots', 'notes', 'note_audio', 'warranty_history'];
      return tables.map(t => ({
        name: t,
        count: getLocalData(t).length,
        size: JSON.stringify(getLocalData(t)).length
      }));
    }
  },
  hydrateLocalMirror: async () => hydrateTableMirrorFromIdb(),
  setFullLocalTable: async (table: string, data: any[], skipBroadcast = true) => {
    await setLocalData(table, data, skipBroadcast);
  },
  clearLocalDeleteRecords: (table: string, ids: string[]) => clearLocalDeleteRecords(table, ids),
  waitForPendingWrites: async () => waitForPendingTableMirrorWrites(),
  prices: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('prices:list', async () => {
      try {
        let query = supabase.from('prices').select('*');
        const { data, error } = await query.order('model', { ascending: true });
        if (error) throw error;
        tryCacheUserIdFromRows(data);

        const deletedSet = new Set(getLocalDeletedIds('prices'));
        const local = getLocalData('prices');
        const localMap = new Map(local.map((item: any) => [item.id, item]));
        const merged = (data || [])
          .filter((dbItem: any) => dbItem && dbItem.id && !deletedSet.has(dbItem.id))
          .map((dbItem: any) => {
            const localItem = localMap.get(dbItem.id);
            if (localItem) {
              return { ...localItem, ...dbItem };
            }
            return dbItem;
          });
        const mergedIds = new Set(merged.map((m: any) => m.id));
        local.forEach((l: any) => {
          if (l && l.id && !deletedSet.has(l.id) && !mergedIds.has(l.id)) {
            merged.push(l);
          }
        });

        setLocalData('prices', merged, true);
        return merged as PriceTableItem[];
      } catch (err: any) {
        notifyOffline(err);
        return getLocalData('prices') as PriceTableItem[];
      }
      }, { ttlMs: 5000, bypassCache: options?.bypassCache });
    },
    create: async (data: Omit<PriceTableItem, 'id'>) => {
      const id = generateId();
      const insertData = { ...data, id } as any;
      try {
        const userId = await getCurrentUserId();
        if (userId) {
          insertData.user_id = userId;
        }
        const { data: newItem, error } = await supabase.from('prices').insert(insertData).select().single();
        if (error) throw error;
        
        const local = getLocalData('prices');
        setLocalData('prices', [...local, newItem]);
        cloudApi.upsertItem('prices', newItem).catch(err => console.warn('[Cloud Upsert Price] Warn:', err));
        notifyDataMutation('prices', 'create', newItem);
        return newItem as PriceTableItem;
      } catch (err: any) {
        notifyOffline(err);
        const newItem = { ...data, id } as PriceTableItem;
        const local = getLocalData('prices');
        setLocalData('prices', [...local, newItem]);
        cloudApi.upsertItem('prices', newItem).catch(err => console.warn('[Cloud Upsert Price] Warn:', err));
        notifyDataMutation('prices', 'create', newItem);
        return newItem;
      }
    },
    update: async (id: string, data: Partial<PriceTableItem>) => {
      try {
        const updateData = { ...data } as any;

        if (missingColumnsByTable['prices']) {
          for (const col of missingColumnsByTable['prices']) {
            delete updateData[col];
          }
        }

        try {
          const { error } = await supabase.from('prices').update(updateData).eq('id', id);
          if (error) {
            const isColumnError = error.code === '42703' || error.message?.includes('user_id') || error.message?.includes('coluna') || error.message?.includes('column');
            if (isColumnError) {
              const match = error.message?.match(/"([^"]+)"/) || error.message?.match(/column ['"](.+?)['"]/);
              if (match && match[1]) {
                if (!missingColumnsByTable['prices']) missingColumnsByTable['prices'] = new Set();
                missingColumnsByTable['prices'].add(match[1]);
                delete updateData[match[1]];
              }
              const { user_id, ...cleanData } = updateData;
              await supabase.from('prices').update(cleanData).eq('id', id);
            }
          }
        } catch (dbErr) {
          console.warn('Could not update price in Supabase, continuing with local update:', dbErr);
        }

        const now = new Date().toISOString();
        const local = getLocalData('prices');
        setLocalData('prices', local.map(item => item.id === id ? { ...item, ...data, updated_at: now } : item));
        cloudApi.updateItem('prices', id, { ...updateData, updated_at: now }).catch(err => console.warn('[Cloud Update Price] Warn:', err));
        notifyDataMutation('prices', 'update', { id, ...data, updated_at: now });
      } catch (err: any) {
        if (isConnectionError(err)) {
          notifyOffline(err);
        }
        console.warn('Fallback updating price locally:', err);
        const local = getLocalData('prices');
        setLocalData('prices', local.map(item => item.id === id ? { ...item, ...data } : item));
        cloudApi.updateItem('prices', id, data).catch(err => console.warn('[Cloud Update Price] Warn:', err));
        notifyDataMutation('prices', 'update', { id, ...data });
      }
    },
    delete: async (id: string) => {
      recordLocalDelete('prices', id);
      const local = getLocalData('prices');
      setLocalData('prices', local.filter(item => item.id !== id));
      cloudApi.deleteItem('prices', id).catch(err => console.warn('[Cloud Delete] Warn:', err));
      notifyDataMutation('prices', 'delete', { id });

      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('prices').delete().eq('id', id);
        if (userId) {
          query = query;
        }
        const { error } = await query;
        if (error) throw error;
      } catch (err: any) {
        notifyOffline(err);
        return;
      }
    }
  },
  iphones: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('iphones:list', async () => {
      try {
        let items: iPhone[] = [];
        const { data, error } = await supabase.from('iphones').select('*').order('buy_date', { ascending: false });
        if (!error && data && data.length > 0) {
          const deletedSet = new Set(getLocalDeletedIds('iphones'));
          const dataIds = new Set(data.map((d: any) => d.id));
          const local = getLocalData('iphones');
          const localOnly = local.filter((l: any) => l && l.id && !deletedSet.has(l.id) && !dataIds.has(l.id));
          items = [...data.filter(d => !deletedSet.has(d.id)), ...localOnly];
        } else {
          items = getLocalData('iphones');
          if (items.length === 0) {
            const cloudItems = await cloudApi.fetchTable('iphones');
            if (cloudItems && cloudItems.length > 0) {
              items = cloudItems;
            }
          }
        }
        if (items.length > 0) {
          const salesList = getLocalData('sales') || [];
          const soldIds = new Set<string>();
          for (const sale of salesList) {
            if (!sale) continue;
            if (sale.iphone_id) soldIds.add(sale.iphone_id);
            let saleItems = sale.items;
            if (typeof saleItems === 'string') {
              try { saleItems = JSON.parse(saleItems); } catch { saleItems = []; }
            }
            if (Array.isArray(saleItems)) {
              for (const it of saleItems) {
                if (it?.id && (!it.type || it.type === 'iphone')) soldIds.add(it.id);
              }
            }
          }
          items = items.map(item =>
            item && item.id && soldIds.has(item.id) && item.status !== 'vendido'
              ? { ...item, status: 'vendido' as const }
              : item
          );
          setLocalData('iphones', items, true);
        }
        return items as iPhone[];
      } catch (err: any) {
        notifyOffline(err);
        let local = getLocalData('iphones');
        if (local.length === 0) {
          const cloud = await cloudApi.fetchTable('iphones');
          if (cloud && cloud.length > 0) {
            local = cloud;
            setLocalData('iphones', local, true);
          }
        }
        return local as iPhone[];
      }
      }, { ttlMs: 4000, bypassCache: options?.bypassCache });
    },
    create: async (data: Omit<iPhone, 'id'>) => {
      const id = generateId();
      const insertData = { ...data, id } as any;
      try {
        const { data: newItem, error } = await supabase.from('iphones').insert(insertData).select().single();
        if (error) throw error;
        const local = getLocalData('iphones');
        setLocalData('iphones', [...local, newItem]);
        return newItem as iPhone;
      } catch (err: any) {
        notifyOffline(err);
        const newItem = { ...data, id } as iPhone;
        const local = getLocalData('iphones');
        setLocalData('iphones', [...local, newItem]);
        return newItem;
      }
    },
    update: async (id: string, data: Partial<iPhone>) => {
      try {
        await supabase.from('iphones').update(data).eq('id', id);
        const local = getLocalData('iphones');
        setLocalData('iphones', local.map(item => item.id === id ? { ...item, ...data } : item));
      } catch (err: any) {
        notifyOffline(err);
        const local = getLocalData('iphones');
        setLocalData('iphones', local.map(item => item.id === id ? { ...item, ...data } : item));
      }
    },
    delete: async (id: string) => {
      const local = getLocalData('iphones');
      setLocalData('iphones', local.filter(item => item.id !== id));
      try {
        await supabase.from('iphones').delete().eq('id', id);
      } catch (err: any) {
        notifyOffline(err);
      }
    }
  },
  products: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('products:list', async () => {
      const getRecordTs = (item: any) => {
        const ts = new Date(item?.updated_at || item?.created_at || 0).getTime();
        return Number.isFinite(ts) ? ts : 0;
      };
      const normalizeProduct = (item: any) => {
        if (!item) return item;
        const rawQty =
          item.stock_quantity !== undefined && item.stock_quantity !== null && item.stock_quantity !== ''
            ? item.stock_quantity
            : item.current_stock;
        const hasQty = rawQty !== undefined && rawQty !== null && rawQty !== '';
        const qty = hasQty ? Math.max(0, Math.round(Number(rawQty) || 0)) : (item.status === 'vendido' ? 0 : 1);
        const status = qty <= 0 || item.status === 'vendido' ? 'vendido' : 'disponivel';
        return {
          ...item,
          stock_quantity: status === 'vendido' ? 0 : qty,
          status,
        };
      };
      const mergeProductIntoMap = (map: Map<string, any>, candidate: any, deletedSet: Set<string>) => {
        if (!candidate || !candidate.id || deletedSet.has(candidate.id)) return;
        const normalized = normalizeProduct(candidate);
        const existing = map.get(normalized.id);
        if (!existing) {
          map.set(normalized.id, normalized);
          return;
        }
        const existingTs = getRecordTs(existing);
        const candidateTs = getRecordTs(normalized);
        if (candidateTs > existingTs) {
          map.set(normalized.id, normalizeProduct({ ...existing, ...normalized }));
        } else if (candidateTs === existingTs) {
          // If timestamps tie and one explicitly marked vendido / 0 stock, honor the sold state
          if (normalized.status === 'vendido' && existing.status !== 'vendido') {
            map.set(normalized.id, normalizeProduct({ ...existing, ...normalized }));
          }
        }
      };

      try {
        const [supaRes, cloudRes] = await Promise.all([
          Promise.resolve(supabase.from('products').select('*').order('name', { ascending: true })).catch(() => ({ data: null, error: true })),
          cloudApi.fetchTable('products').catch(() => [])
        ]);

        const supaData = supaRes && !supaRes.error && supaRes.data ? supaRes.data : [];
        const cloudProducts = Array.isArray(cloudRes) ? cloudRes : [];

        const localData = getLocalData('products') || [];
        const deletedSet = new Set<string>(getLocalDeletedIds('products'));

        const map = new Map<string, any>();
        for (const item of supaData) mergeProductIntoMap(map, item, deletedSet);
        for (const item of cloudProducts) mergeProductIntoMap(map, item, deletedSet);
        for (const item of localData) mergeProductIntoMap(map, item, deletedSet);

        // Remove any default fallback placeholder products if present
        for (const [key, val] of map.entries()) {
          if (key.startsWith('prod-def-') || val?.id?.startsWith('prod-def-')) {
            map.delete(key);
          }
        }

        // Also extract products from completed sales so sold products appear in inventory with status 'vendido'
        const salesList = getLocalData('sales') || [];
        const iphonesById = new Map<string, any>((getLocalData('iphones') || []).map((i: any) => [i.id, i]));
        const consolesById = new Map<string, any>((getLocalData('consoles') || []).map((c: any) => [c.id, c]));

        for (const sale of salesList) {
          if (!sale) continue;
          let saleItems = sale.items;
          if (typeof saleItems === 'string') {
            try { saleItems = JSON.parse(saleItems); } catch(e) { saleItems = []; }
          }
          if (Array.isArray(saleItems) && saleItems.length > 0) {
            for (const it of saleItems) {
              const prodId = it.id || `sale-item-${sale.id}-${it.name}`;
              if (deletedSet.has(prodId)) continue;
              let buyPrice = Number(it.cost_price || 0);
              if (!buyPrice && it.type === 'iphone' && it.id) {
                const foundIphone = iphonesById.get(it.id);
                if (foundIphone) buyPrice = Number(foundIphone.buy_price || 0);
              } else if (!buyPrice && it.type === 'console' && it.id) {
                const foundConsole = consolesById.get(it.id);
                if (foundConsole) buyPrice = Number(foundConsole.buy_price || 0);
              }
              if (!buyPrice) buyPrice = Number(sale.buy_price || 0);

              if (!map.has(prodId)) {
                map.set(prodId, {
                  id: prodId,
                  name: it.name || it.model || 'Produto Vendido',
                  category: it.type === 'iphone' ? 'iPhone' : (it.type === 'console' ? 'Games' : 'Smartphone'),
                  description: `Vendido em ${sale.sale_date || 'Data recente'}`,
                  buy_price: buyPrice,
                  sell_price: Number(it.price || sale.sell_price || 0),
                  stock_quantity: 0,
                  status: 'vendido',
                  created_at: sale.sale_date || new Date().toISOString()
                });
              } else {
                const existing = map.get(prodId);
                if (existing) {
                  existing.status = 'vendido';
                  existing.stock_quantity = 0;
                  if (!existing.buy_price || existing.buy_price === 0) {
                    existing.buy_price = buyPrice;
                  }
                }
              }
            }
          } else {
            let itemName = sale.item_name;
            let cat = 'iPhone';
            let prodId = sale.product_id || sale.iphone_id || sale.console_id || `sale-${sale.id}`;
            if (deletedSet.has(prodId)) continue;
            let buyPrice = Number(sale.buy_price || 0);

            if (sale.iphone_id) {
              const foundIphone = iphonesById.get(sale.iphone_id);
              if (foundIphone) {
                itemName = `${foundIphone.model} ${foundIphone.storage || ''} (${foundIphone.color || ''})`.trim();
                if (!buyPrice) buyPrice = Number(foundIphone.buy_price || 0);
              }
              cat = 'iPhone';
            } else if (sale.console_id) {
              const foundConsole = consolesById.get(sale.console_id);
              if (foundConsole) {
                itemName = `${foundConsole.model} - ${foundConsole.version || ''}`.trim();
                if (!buyPrice) buyPrice = Number(foundConsole.buy_price || 0);
              }
              cat = 'Games';
            }

            if (itemName && !map.has(prodId)) {
              map.set(prodId, {
                id: prodId,
                name: itemName,
                category: cat,
                description: `Vendido para ${sale.client_name || 'Cliente'}`,
                buy_price: buyPrice,
                sell_price: Number(sale.sell_price || 0),
                stock_quantity: 0,
                status: 'vendido',
                created_at: sale.sale_date || new Date().toISOString()
              });
            } else if (prodId && map.has(prodId)) {
              const existing = map.get(prodId);
              if (existing) {
                existing.status = 'vendido';
                existing.stock_quantity = 0;
                if (!existing.buy_price || existing.buy_price === 0) {
                  existing.buy_price = buyPrice;
                }
              }
            }
          }
        }

        const merged = Array.from(map.values()).map(normalizeProduct);
        setLocalData('products', merged, true);
        return merged as Product[];
      } catch (err: any) {
        notifyOffline(err);
        return getLocalData('products') as Product[];
      }
      }, { ttlMs: 4000, bypassCache: options?.bypassCache });
    },
    create: async (data: Omit<Product, 'id'>) => {
      const id = generateId();
      const nowIso = new Date().toISOString();
      const qty = data.stock_quantity !== undefined ? Math.max(0, Math.round(Number(data.stock_quantity) || 0)) : 1;
      const status = qty <= 0 || data.status === 'vendido' ? 'vendido' : 'disponivel';
      const localItem = {
        ...data,
        id,
        supplier_id: data.supplier_id || null,
        stock_quantity: status === 'vendido' ? 0 : qty,
        status,
        created_at: (data as any).created_at || nowIso,
        updated_at: nowIso,
      } as Product;

      const local = getLocalData('products');
      setLocalData('products', [...local, localItem]);

      try {
        let supaPayload = sanitizeProductForSupabase({ ...localItem });
        let inserted: any = null;
        for (let attempt = 0; attempt < 5; attempt++) {
          const { data: newItem, error } = await supabase.from('products').insert(supaPayload).select().single();
          if (!error) {
            inserted = newItem;
            break;
          }
          const missingCol = extractMissingColumnName(error);
          if (missingCol && missingCol in supaPayload) {
            delete supaPayload[missingCol];
          } else {
            throw error;
          }
        }
        const finalItem = inserted ? { ...localItem, ...inserted } : localItem;
        setLocalData('products', [...local, finalItem]);
        cloudApi.upsertItem('products', finalItem).catch(() => {});
        notifyDataMutation('products', 'create', finalItem);
        return finalItem as Product;
      } catch (err: any) {
        notifyOffline(err);
        cloudApi.upsertItem('products', localItem).catch(() => {});
        notifyDataMutation('products', 'create', localItem);
        return localItem;
      }
    },
    update: async (id: string, data: Partial<Product>) => {
      const nowIso = new Date().toISOString();
      const local = getLocalData('products');
      const existing = local.find((item: any) => item.id === id) || { id };

      const merged: any = {
        ...existing,
        ...data,
        id,
        updated_at: nowIso,
      };
      if ('supplier_id' in merged && !merged.supplier_id) {
        merged.supplier_id = null;
      }
      if ('stock_quantity' in data) {
        const qty = Math.max(0, Math.round(Number(data.stock_quantity) || 0));
        merged.stock_quantity = qty;
        if (!('status' in data)) {
          merged.status = qty <= 0 ? 'vendido' : 'disponivel';
        } else if (qty <= 0) {
          merged.status = 'vendido';
        }
      } else if (data.status === 'vendido') {
        merged.stock_quantity = 0;
      }

      const updatedList = local.some((item: any) => item.id === id)
        ? local.map((item: any) => (item.id === id ? merged : item))
        : [...local, merged];
      setLocalData('products', updatedList);

      try {
        let supaPayload = sanitizeProductForSupabase({ ...data, updated_at: nowIso });
        if ('stock_quantity' in merged) supaPayload.stock_quantity = merged.stock_quantity;
        if ('status' in merged) supaPayload.status = merged.status;
        delete supaPayload.id;

        let updatedRowsCount = -1;
        for (let attempt = 0; attempt < 5; attempt++) {
          const { data: updatedRows, error } = await supabase.from('products').update(supaPayload).eq('id', id).select('id');
          if (!error) {
            updatedRowsCount = Array.isArray(updatedRows) ? updatedRows.length : 0;
            break;
          }
          const missingCol = extractMissingColumnName(error);
          if (missingCol && missingCol in supaPayload) {
            delete supaPayload[missingCol];
          } else {
            throw error;
          }
        }

        if (updatedRowsCount === 0) {
          let upsertPayload = sanitizeProductForSupabase({ ...merged, id });
          for (let attempt = 0; attempt < 5; attempt++) {
            const { error: upsertErr } = await supabase.from('products').upsert(upsertPayload);
            if (!upsertErr) break;
            const missingCol = extractMissingColumnName(upsertErr);
            if (missingCol && missingCol in upsertPayload) {
              delete upsertPayload[missingCol];
            } else {
              break;
            }
          }
        }
      } catch (err: any) {
        notifyOffline(err);
      }

      await Promise.race([
        cloudApi.updateItem('products', id, merged).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      notifyDataMutation('products', 'update', merged);
    },
    delete: async (id: string) => {
      recordLocalDelete('products', id);
      const local = getLocalData('products');
      setLocalData('products', local.filter(item => item.id !== id));
      try {
        await supabase.from('products').delete().eq('id', id);
      } catch (err: any) {
        notifyOffline(err);
      }
      await Promise.race([
        cloudApi.deleteItem('products', id).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      notifyDataMutation('products', 'delete', { id });
    }
  },
  clients: {

    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('clients:list', async () => {
      try {
        let query = supabase.from('clients').select('*');
        const { data, error } = await query.order('name', { ascending: true });
        if (error) throw error;
        tryCacheUserIdFromRows(data);

        const deletedSet = new Set(getLocalDeletedIds('clients'));
        const local = getLocalData('clients');
        const dbItems = (data || []).filter(d => d && d.id && !deletedSet.has(d.id));
        
        // Merge db items with local items by ID
        const map = new Map<string, Client>();
        for (const item of dbItems) {
          map.set(item.id, item);
        }
        for (const item of local) {
          if (item && item.id && !deletedSet.has(item.id)) {
            const existing = map.get(item.id);
            if (!existing) {
              map.set(item.id, item);
            } else {
              const localTime = new Date(item.updated_at || item.created_at || 0).getTime();
              const dbTime = new Date(existing.updated_at || existing.created_at || 0).getTime();
              
              if (localTime >= dbTime) {
                map.set(item.id, { ...existing, ...item });
              } else {
                map.set(item.id, { ...item, ...existing });
              }
            }
          }
        }
        
        const merged = Array.from(map.values());
        setLocalData('clients', merged, true);
        return merged as Client[];
      } catch (err: any) {
        notifyOffline(err);
        return getLocalData('clients') as Client[];
      }
      }, { ttlMs: 5000, bypassCache: options?.bypassCache });
    },
    create: async (data: Omit<Client, 'id'>) => {
      const id = generateId();
      const insertData = { ...data, id } as any;
      try {
        const userId = await getCurrentUserId();
        if (userId) {
          insertData.user_id = userId;
        }

        // 1. Check if a client with the same CPF, phone, or email already exists in Supabase
        let existingId: string | null = null;
        const cleanCpf = data.cpf ? data.cpf.replace(/\D/g, '') : '';
        const cleanPhone = data.phone ? data.phone.replace(/\D/g, '') : '';
        const cleanEmail = data.email ? data.email.trim().toLowerCase() : '';

        try {
          if (cleanCpf) {
            const { data: found } = await supabase.from('clients').select('id').eq('cpf', data.cpf).maybeSingle();
            if (found) existingId = found.id;
          }
          if (!existingId && cleanPhone) {
            const { data: found } = await supabase.from('clients').select('id').eq('phone', data.phone).maybeSingle();
            if (found) existingId = found.id;
          }
          if (!existingId && cleanEmail) {
            const { data: found } = await supabase.from('clients').select('id').eq('email', data.email).maybeSingle();
            if (found) existingId = found.id;
          }
        } catch (findErr) {
          console.warn("Could not query existing client in Supabase:", findErr);
        }

        if (existingId) {
          console.log(`Cliente já existente detectado com ID: ${existingId}. Atualizando em vez de criar duplicado.`);
          const { id: _, ...updateData } = insertData;
          await db.clients.update(existingId, updateData);
          
          // Return the updated client object
          const updatedClient = { ...insertData, id: existingId } as Client;
          return updatedClient;
        }
        
        let newItem: any = null;
        let attemptError: any = null;
        let currentData = sanitizeClientForSupabase({ ...insertData });
        if (missingColumnsByTable['clients']) {
          for (const col of missingColumnsByTable['clients']) {
            delete currentData[col];
          }
        }
        let maxRetries = 20; // Safeguard against infinite loops
        
        while (maxRetries > 0) {
          const { data: resData, error } = await supabase.from('clients').insert(currentData).select().single();
          if (!error) {
            // Merge original insertData so client-side/cloud fields stripped for Supabase schema remain preserved locally
            newItem = { ...insertData, ...resData };
            attemptError = null;
            break;
          }
          
          attemptError = error;
          const missingCol = extractMissingColumnName(error);
          if (missingCol && missingCol in currentData) {
            if (!missingColumnsByTable['clients']) missingColumnsByTable['clients'] = new Set();
            missingColumnsByTable['clients'].add(missingCol);
            delete currentData[missingCol];
            maxRetries--;
            continue;
          }
          
          if (error.message?.includes('user_id') && currentData.user_id) {
            delete currentData.user_id;
            maxRetries--;
            continue;
          }
          
          break;
        }

        if (attemptError) {
          // Check for RLS violation
          if (attemptError.code === '42501' || attemptError.message?.includes('row-level security')) {
            console.warn('RLS Violation on clients table. Using local fallback.', attemptError);
            const fallbackNow = new Date().toISOString();
            const fallbackItem = { ...insertData, created_at: insertData.created_at || fallbackNow, updated_at: fallbackNow } as Client;
            const local = getLocalData('clients');
            setLocalData('clients', [...local, fallbackItem]);
            notifyDataMutation('clients', 'create', fallbackItem);
            await Promise.race([
              cloudApi.upsertItem('clients', fallbackItem).catch(() => false),
              new Promise((r) => setTimeout(r, 2000)),
            ]);
            return fallbackItem;
          }
          throw attemptError;
        }

        const clientNow = new Date().toISOString();
        const canonicalItem = { ...insertData, ...newItem, created_at: newItem?.created_at || insertData.created_at || clientNow, updated_at: clientNow } as Client;
        const local = getLocalData('clients');
        const updatedLocal = [...local.filter(l => l.id !== canonicalItem.id), canonicalItem];
        setLocalData('clients', updatedLocal);
        notifyDataMutation('clients', 'create', canonicalItem);
        await Promise.race([
          cloudApi.upsertItem('clients', canonicalItem).catch(err => console.warn('[Cloud Upsert Client] Warn:', err)),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
        return canonicalItem;
      } catch (err: any) {
        if (isConnectionError(err)) {
          notifyOffline(err);
        }
        
        // Local UPSERT fallback
        const local = getLocalData('clients');
        const cleanCpf = data.cpf ? data.cpf.replace(/\D/g, '') : '';
        const cleanPhone = data.phone ? data.phone.replace(/\D/g, '') : '';
        const cleanEmail = data.email ? data.email.trim().toLowerCase() : '';
        
        let localExisting = local.find(l => 
          (cleanCpf && l.cpf && l.cpf.replace(/\D/g, '') === cleanCpf) ||
          (cleanPhone && l.phone && l.phone.replace(/\D/g, '') === cleanPhone) ||
          (cleanEmail && l.email && l.email.trim().toLowerCase() === cleanEmail)
        );

        const now = new Date().toISOString();
        if (localExisting) {
          console.log(`Local existing client found. Updating...`);
          const updated = { ...localExisting, ...data, updated_at: now } as Client;
          const updatedLocalList = local.map(item => 
            item.id === localExisting.id ? updated : item
          );
          setLocalData('clients', updatedLocalList);
          notifyDataMutation('clients', 'update', updated);
          await Promise.race([
            cloudApi.upsertItem('clients', updated).catch(err => console.warn('[Cloud Upsert Client] Warn:', err)),
            new Promise((r) => setTimeout(r, 2000)),
          ]);
          return updated;
        } else {
          const newItem = { ...data, id, updated_at: now, created_at: now } as Client;
          setLocalData('clients', [...local, newItem]);
          notifyDataMutation('clients', 'create', newItem);
          await Promise.race([
            cloudApi.upsertItem('clients', newItem).catch(err => console.warn('[Cloud Upsert Client] Warn:', err)),
            new Promise((r) => setTimeout(r, 2000)),
          ]);
          return newItem;
        }
      }
    },
    update: async (id: string, data: Partial<Client>) => {
      const now = new Date().toISOString();
      try {
        const updateData = sanitizeClientForSupabase({ ...data });

        if (missingColumnsByTable['clients']) {
          for (const col of missingColumnsByTable['clients']) {
            delete updateData[col];
          }
        }

        try {
          const cleanDataForDb: any = { ...updateData, updated_at: now };

          for (let attempt = 0; attempt < 10; attempt++) {
            const { error } = await supabase.from('clients').update(cleanDataForDb).eq('id', id);
            if (!error) break;
            const missingCol = extractMissingColumnName(error);
            if (missingCol && missingCol in cleanDataForDb) {
              if (!missingColumnsByTable['clients']) missingColumnsByTable['clients'] = new Set();
              missingColumnsByTable['clients'].add(missingCol);
              delete cleanDataForDb[missingCol];
              continue;
            }
            if (error.message?.includes('user_id') && cleanDataForDb.user_id) {
              delete cleanDataForDb.user_id;
              continue;
            }
            break;
          }
        } catch (dbErr) {
          console.warn('Could not update client in Supabase, continuing with local update:', dbErr);
        }

        const local = getLocalData('clients');
        const existingLocal = local.find(item => item.id === id) || {};
        const mergedClient = { ...existingLocal, ...data, id, updated_at: now };
        setLocalData('clients', local.some(item => item.id === id)
          ? local.map(item => item.id === id ? mergedClient : item)
          : [...local, mergedClient]);
        notifyDataMutation('clients', 'update', mergedClient);
        await Promise.race([
          cloudApi.upsertItem('clients', mergedClient).catch(err => console.warn('[Cloud Update Client] Warn:', err)),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      } catch (err: any) {
        if (isConnectionError(err)) {
          notifyOffline(err);
        }
        console.warn('Fallback updating client locally:', err);
        const local = getLocalData('clients');
        const existingLocal = local.find(item => item.id === id) || {};
        const mergedClient = { ...existingLocal, ...data, id, updated_at: now };
        setLocalData('clients', local.some(item => item.id === id)
          ? local.map(item => item.id === id ? mergedClient : item)
          : [...local, mergedClient]);
        notifyDataMutation('clients', 'update', mergedClient);
        await Promise.race([
          cloudApi.upsertItem('clients', mergedClient).catch(err => console.warn('[Cloud Update Client] Warn:', err)),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      }
    },
    delete: async (id: string) => {
      const local = getLocalData('clients');
      const targetClient = local.find(item => item.id === id);
      if (targetClient && typeof window !== 'undefined') {
        try {
          const existingMeta = getCachedLocalJson<Array<{ id?: string; name?: string; cpf?: string; phone?: string }>>(
            'db_deleted_clients_meta',
            []
          );
          if (!existingMeta.some(m => m?.id === id)) {
            const nextMeta = [
              ...existingMeta.slice(-199),
              {
                id,
                name: targetClient.name,
                cpf: targetClient.cpf,
                phone: targetClient.phone,
              },
            ];
            const serialized = JSON.stringify(nextMeta);
            safeSetLocalStorage('db_deleted_clients_meta', serialized);
            primeCachedLocalJson('db_deleted_clients_meta', serialized, nextMeta);
          }
        } catch {}
      }

      recordLocalDelete('clients', id);
      setLocalData('clients', local.filter(item => item.id !== id));
      notifyDataMutation('clients', 'delete', { id });

      await Promise.race([
        cloudApi.deleteItem('clients', id).catch(err => console.warn('[Cloud Delete] Warn:', err)),
        new Promise((r) => setTimeout(r, 1500)),
      ]);

      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('clients').delete().eq('id', id);
        if (userId) {
          query = query;
        }
        await query;
      } catch (err: any) {
        console.warn('Supabase delete error (handled):', err);
      }
    }
  },
  suppliers: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('suppliers:list', async () => {
      try {
        let query = supabase.from('suppliers').select('*');
        const { data, error } = await query.order('name', { ascending: true });
        if (error) throw error;
        tryCacheUserIdFromRows(data);
        
        // Merge with local data to prevent wiping out RLS-fallback items
        const local = getLocalData('suppliers');
        const remoteIds = new Set((data || []).map((d: any) => d.id));
        const merged = [...(data || []), ...local.filter(l => !remoteIds.has(l.id))];
        setLocalData('suppliers', merged, true);
        return merged as Supplier[];
      } catch (err: any) {
        notifyOffline(err);
        return getLocalData('suppliers') as Supplier[];
      }
      }, { ttlMs: 6000, bypassCache: options?.bypassCache });
    },
    create: async (data: Omit<Supplier, 'id'>) => {
      const id = generateId();
      const rawInsert = { ...data, id } as any;
      try {
        const userId = await getCurrentUserId();
        if (userId) {
          rawInsert.user_id = userId;
        }
        const insertData = sanitizeSupplierForSupabase(rawInsert);
        let { data: newItem, error } = await supabase.from('suppliers').insert(insertData).select().single();
        
        if (error) {
          const isColumnError = error.code === '42703' || error.message?.includes('user_id') || error.message?.includes('coluna');
          if (isColumnError) {
            const { user_id, ...cleanData } = insertData;
            const { data: retryItem, error: retryError } = await supabase.from('suppliers').insert(cleanData).select().single();
            if (!retryError) {
              newItem = retryItem;
              error = null;
            } else {
              error = retryError;
            }
          }
        }

        if (error) {
          if (error.code === '42501' || error.message?.includes('row-level security')) {
            console.warn('RLS Violation on suppliers table. Falling back to local storage.', error);
          }
          const fallbackItem = { ...insertData } as Supplier;
          const local = getLocalData('suppliers');
          setLocalData('suppliers', [...local, fallbackItem]);
          cloudApi.upsertItem('suppliers', fallbackItem).catch(err => console.warn('[Cloud Upsert Supplier] Warn:', err));
          notifyDataMutation('suppliers', 'create', fallbackItem);
          return fallbackItem;
        }

        const local = getLocalData('suppliers');
        const updatedLocal = [...local.filter(l => l.id !== newItem.id), newItem];
        setLocalData('suppliers', updatedLocal);
        cloudApi.upsertItem('suppliers', newItem).catch(err => console.warn('[Cloud Upsert Supplier] Warn:', err));
        notifyDataMutation('suppliers', 'create', newItem);
        return newItem as Supplier;
      } catch (err: any) {
        notifyOffline(err);
        const now = new Date().toISOString();
        const newItem = { ...data, id, updated_at: now, created_at: now } as Supplier;
        const local = getLocalData('suppliers');
        setLocalData('suppliers', [...local, newItem]);
        cloudApi.upsertItem('suppliers', newItem).catch(err => console.warn('[Cloud Upsert Supplier] Warn:', err));
        notifyDataMutation('suppliers', 'create', newItem);
        return newItem;
      }
    },
    update: async (id: string, data: Partial<Supplier>) => {
      try {
        const updateData = sanitizeSupplierForSupabase({ ...data });

        if (missingColumnsByTable['suppliers']) {
          for (const col of missingColumnsByTable['suppliers']) {
            delete updateData[col];
          }
        }

        try {
          const { error } = await supabase.from('suppliers').update(updateData).eq('id', id);
          if (error) {
            const isColumnError = error.code === '42703' || error.message?.includes('user_id') || error.message?.includes('coluna');
            if (isColumnError) {
              const match = error.message?.match(/"([^"]+)"/);
              if (match && match[1]) {
                if (!missingColumnsByTable['suppliers']) missingColumnsByTable['suppliers'] = new Set();
                missingColumnsByTable['suppliers'].add(match[1]);
                delete updateData[match[1]];
              }
              const { user_id, ...cleanData } = updateData;
              await supabase.from('suppliers').update(cleanData).eq('id', id);
            }
          }
        } catch (dbErr) {
          console.warn('Could not update supplier in Supabase, continuing with local update:', dbErr);
        }

        const now = new Date().toISOString();
        const local = getLocalData('suppliers');
        setLocalData('suppliers', local.map(item => item.id === id ? { ...item, ...data, updated_at: now } : item));
        cloudApi.updateItem('suppliers', id, { ...updateData, updated_at: now }).catch(err => console.warn('[Cloud Update Supplier] Warn:', err));
        notifyDataMutation('suppliers', 'update', { id, ...data, updated_at: now });
      } catch (err: any) {
        if (isConnectionError(err)) {
          notifyOffline(err);
        }
        console.warn('Fallback updating supplier locally:', err);
        const local = getLocalData('suppliers');
        setLocalData('suppliers', local.map(item => item.id === id ? { ...item, ...data } : item));
        cloudApi.updateItem('suppliers', id, data).catch(err => console.warn('[Cloud Update Supplier] Warn:', err));
        notifyDataMutation('suppliers', 'update', { id, ...data });
      }
    },
    delete: async (id: string) => {
      recordLocalDelete('suppliers', id);
      const local = getLocalData('suppliers');
      setLocalData('suppliers', local.filter(item => item.id !== id));
      cloudApi.deleteItem('suppliers', id).catch(err => console.warn('[Cloud Delete] Warn:', err));
      notifyDataMutation('suppliers', 'delete', { id });

      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('suppliers').delete().eq('id', id);
        if (userId) {
          query = query;
        }
        await query;
      } catch (err: any) {
        console.warn('Supabase delete error (handled):', err);
      }
    }
  },
  consoles: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('consoles:list', async () => {
      try {
        let query = supabase.from('consoles').select('*');
        const { data, error } = await query.order('buy_date', { ascending: false });
        if (error) throw error;
        tryCacheUserIdFromRows(data);
        
        const deletedSet = new Set(getLocalDeletedIds('consoles'));
        const local = getLocalData('consoles');
        const localMap = new Map(local.map((item: any) => [item.id, item]));
        const merged = (data || [])
          .filter((dbItem: any) => dbItem && dbItem.id && !deletedSet.has(dbItem.id))
          .map((dbItem: any) => {
            const localItem = localMap.get(dbItem.id);
            if (localItem) {
              return { ...localItem, ...dbItem, ram: dbItem.ram || localItem.ram || '' };
            }
            return dbItem;
          });
        const mergedIds = new Set(merged.map((m: any) => m.id));
        local.forEach((l: any) => {
          if (l && l.id && !deletedSet.has(l.id) && !mergedIds.has(l.id)) {
            merged.push(l);
          }
        });

        const salesList = getLocalData('sales') || [];
        const soldConsoleIds = new Set<string>();
        for (const sale of salesList) {
          if (!sale) continue;
          if (sale.console_id) soldConsoleIds.add(sale.console_id);
          let saleItems = sale.items;
          if (typeof saleItems === 'string') {
            try { saleItems = JSON.parse(saleItems); } catch { saleItems = []; }
          }
          if (Array.isArray(saleItems)) {
            for (const it of saleItems) {
              if (it?.id && (!it.type || it.type === 'console')) soldConsoleIds.add(it.id);
            }
          }
        }
        const normalizedMerged = merged.map((c: any) =>
          c && c.id && soldConsoleIds.has(c.id) && c.status !== 'vendido'
            ? { ...c, status: 'vendido' }
            : c
        );

        setLocalData('consoles', normalizedMerged, true);
        return normalizedMerged as Console[];
      } catch (err: any) {
        notifyOffline(err);
        return getLocalData('consoles') as Console[];
      }
      }, { ttlMs: 4000, bypassCache: options?.bypassCache });
    },
    create: async (data: Omit<Console, 'id'>) => {
      const id = generateId();
      clearLocalDeleteRecord('consoles', id);
      const insertData = { ...data, id } as any;
      try {
        const userId = await getCurrentUserId();
        if (userId) {
          insertData.user_id = userId;
        }
        let { data: newItem, error } = await supabase.from('consoles').insert(insertData).select().single();
        
        if (error) {
          const isCheckConstraintError = error.code === '23514' || error.message?.includes('check constraint');
          const isColumnError = error.code === '42703' || error.message?.includes('user_id') || error.message?.includes('coluna') || error.message?.includes('column');
          
          if (isCheckConstraintError) {
             const cleanData = { ...insertData };
             if (cleanData.condition && cleanData.condition.includes('_')) {
                 cleanData.condition = cleanData.condition.split('_')[0];
             } else {
                 cleanData.condition = 'seminovo';
             }
             const { data: retryItem, error: retryError } = await supabase.from('consoles').insert(cleanData).select().single();
             if (!retryError) {
               newItem = { ...insertData, ...retryItem, condition: insertData.condition };
               error = null;
             } else {
                error = retryError;
             }
          }

          if (error && isColumnError) {
            const match = error.message?.match(/"([^"]+)"/) || error.message?.match(/column ['"](.+?)['"]/);
            if (match && match[1]) {
              if (!missingColumnsByTable['consoles']) missingColumnsByTable['consoles'] = new Set();
              missingColumnsByTable['consoles'].add(match[1]);
            }
            const cleanData = { ...insertData };
            delete cleanData.user_id;
            if (match && match[1]) delete cleanData[match[1]];
            delete cleanData.ram;
            
            // Just in case it also has a condition constraint
            if (cleanData.condition && cleanData.condition.includes('_')) {
                 cleanData.condition = cleanData.condition.split('_')[0];
            }

            const { data: retryItem, error: retryError } = await supabase.from('consoles').insert(cleanData).select().single();
            if (!retryError) {
              newItem = { ...insertData, ...retryItem, condition: insertData.condition };
              error = null;
            } else {
              newItem = { ...insertData };
              error = null;
            }
          }
        }

        if (error) {
          if (error.code === '42501' || error.message?.includes('row-level security')) {
            console.warn('RLS Violation on consoles table. Falling back to local storage.', error);
          }
          const fallbackItem = { ...insertData } as Console;
          const local = getLocalData('consoles');
          setLocalData('consoles', [...local, fallbackItem]);
          cloudApi.upsertItem('consoles', fallbackItem).catch(err => console.warn('[Cloud Upsert Console] Warn:', err));
          notifyDataMutation('consoles', 'create', fallbackItem);
          return fallbackItem;
        }

        const itemToReturn = { ...insertData, ...newItem };
        const local = getLocalData('consoles');
        setLocalData('consoles', [...local, itemToReturn]);
        cloudApi.upsertItem('consoles', itemToReturn).catch(err => console.warn('[Cloud Upsert Console] Warn:', err));
        notifyDataMutation('consoles', 'create', itemToReturn);
        return itemToReturn as Console;
      } catch (err: any) {
        if (isConnectionError(err)) {
          notifyOffline(err);
        }
        const now = new Date().toISOString();
        const newItem = { ...data, id, updated_at: now, created_at: now } as Console;
        const local = getLocalData('consoles');
        setLocalData('consoles', [...local, newItem]);
        cloudApi.upsertItem('consoles', newItem).catch(err => console.warn('[Cloud Upsert Console] Warn:', err));
        notifyDataMutation('consoles', 'create', newItem);
        return newItem;
      }
    },
    update: async (id: string, data: Partial<Console>) => {
      try {
        const updateData = { ...data } as any;

        if (missingColumnsByTable['consoles']) {
          for (const col of missingColumnsByTable['consoles']) {
            delete updateData[col];
          }
        }

        try {
          // Direct update by unique ID
          let currentError = null;
          const { error } = await supabase.from('consoles').update(updateData).eq('id', id);
          currentError = error;
          
          if (currentError) {
            const isCheckConstraintError = currentError.code === '23514' || currentError.message?.includes('check constraint');
            if (isCheckConstraintError && updateData.condition && updateData.condition.includes('_')) {
                updateData.condition = updateData.condition.split('_')[0];
                const { error: retryError } = await supabase.from('consoles').update(updateData).eq('id', id);
                currentError = retryError;
            }
          }
          
          if (currentError) {
            const isColumnError = currentError.code === '42703' || currentError.message?.includes('user_id') || currentError.message?.includes('coluna') || currentError.message?.includes('category');
            if (isColumnError) {
              const match = currentError.message?.match(/"([^"]+)"/);
              if (match && match[1]) {
                if (!missingColumnsByTable['consoles']) missingColumnsByTable['consoles'] = new Set();
                missingColumnsByTable['consoles'].add(match[1]);
                delete updateData[match[1]];
              }
              const { user_id, ...cleanData } = updateData;
              await supabase.from('consoles').update(cleanData).eq('id', id);
            }
          }
        } catch (dbErr) {
          console.warn('Could not update console in Supabase, continuing with local update:', dbErr);
        }

        const now = new Date().toISOString();
        const local = getLocalData('consoles');
        const updatedLocal = local.map(item => item.id === id ? { ...item, ...data, updated_at: now } : item);
        setLocalData('consoles', updatedLocal);
        cloudApi.updateItem('consoles', id, { ...updateData, updated_at: now }).catch(err => console.warn('[Cloud Update Console] Warn:', err));
        notifyDataMutation('consoles', 'update', { id, ...data, updated_at: now });
      } catch (err: any) {
        if (isConnectionError(err)) {
          notifyOffline(err);
        }
        console.warn('Fallback updating console locally:', err);
        const local = getLocalData('consoles');
        const updatedLocal = local.map(item => item.id === id ? { ...item, ...data } : item);
        setLocalData('consoles', updatedLocal);
        cloudApi.updateItem('consoles', id, data).catch(err => console.warn('[Cloud Update Console] Warn:', err));
        notifyDataMutation('consoles', 'update', { id, ...data });
      }
    },
    delete: async (id: string) => {
      recordLocalDelete('consoles', id);
      const local = getLocalData('consoles');
      setLocalData('consoles', local.filter(item => item.id !== id));
      cloudApi.deleteItem('consoles', id).catch(err => console.warn('[Cloud Delete] Warn:', err));
      notifyDataMutation('consoles', 'delete', { id });

      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('consoles').delete().eq('id', id);
        if (userId) {
          query = query;
        }
        await query;
      } catch (err: any) {
        console.warn('Supabase delete error (handled):', err);
      }
    }
  },
  sales: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('sales:list', async () => {
      try {
        let supaData: any[] = [];
        let cloudSales: any[] = [];
        try {
          const [supaRes, fetchedCloud] = await Promise.all([
            Promise.resolve(supabase.from('sales').select('*').order('sale_date', { ascending: false })).catch(() => ({ data: null, error: true })),
            cloudApi.fetchTable('sales').catch(() => [])
          ]);
          if (supaRes && !supaRes.error && supaRes.data) {
            supaData = supaRes.data;
            tryCacheUserIdFromRows(supaData);
          }
          if (Array.isArray(fetchedCloud)) {
            cloudSales = fetchedCloud;
          }
        } catch (e) {}

        if ((!supaData || supaData.length === 0) && cloudSales.length > 0) {
          supaData = cloudSales;
        }

        const cloudSalesMap = new Map<string, any>();
        for (const cs of cloudSales) {
          if (cs && cs.id) cloudSalesMap.set(cs.id, cs);
        }

        const data = supaData;
        
        // Enrich data immediately with cloud & localData cache using O(1) Maps
        const localDataCache = getLocalData('sales');
        const localSalesMap = new Map<string, any>(localDataCache.map((item: any) => [item.id, item]));
        const dataById = new Map<string, any>();
        if (data) {
          for (const row of data) {
            if (row?.id) dataById.set(row.id, row);
            const localItem = localSalesMap.get(row.id);
            const cloudItem = cloudSalesMap.get(row.id);
            if (localItem || cloudItem) {
              if (!row.signature_data) row.signature_data = localItem?.signature_data || cloudItem?.signature_data;
              if (!row.signed_at) row.signed_at = localItem?.signed_at || cloudItem?.signed_at;
              if (!row.signed_ip) row.signed_ip = localItem?.signed_ip || cloudItem?.signed_ip;
              if (!row.first_installment_date) row.first_installment_date = cloudItem?.first_installment_date || localItem?.first_installment_date;
              const bestFreq = resolveBestInstallmentFrequency(row.id, cloudItem?.installment_frequency, localItem?.installment_frequency, row.installment_frequency);
              row.installment_frequency = bestFreq;
              row.installments = resolveBestInstallments(row.id, cloudItem, localItem, row);
            }
          }
        }

        const allCandidateIdsSet = new Set<string>();
        const pendingSyncSet = new Set<string>();
        for (const s of [...(data || []), ...cloudSales, ...localDataCache]) {
          if (!s || !s.id || String(s.id).startsWith('pair_')) continue;
          allCandidateIdsSet.add(s.id);
          const mergedCandidate = {
            ...(localSalesMap.get(s.id) || {}),
            ...(cloudSalesMap.get(s.id) || {}),
            ...(dataById.get(s.id) || {}),
          };
          if (!hasRealSaleSignature(mergedCandidate)) {
            pendingSyncSet.add(s.id);
          }
        }
        const pendingSyncIds = Array.from(pendingSyncSet);

        if (pendingSyncIds.length > 0) {
          try {
            const batchSignedMap = new Map<string, any>();

            // Fetch both D1/Express /api/cloud-db/public_sales AND /api/public-sales?signed=1 in parallel (covers ALL pending sales with zero slice starvation)
            const [supaPubRes, expressBatchMap] = await Promise.all([
              Promise.resolve(supabase.from('public_sales').select('*').in('id', pendingSyncIds)).catch(() => ({ data: null })),
              fetchSignedPublicSalesBatch(Boolean(options?.bypassCache)).catch(() => new Map<string, any>()),
            ]);

            if (Array.isArray(supaPubRes?.data)) {
              for (const sig of supaPubRes.data) {
                const targetSaleId = sig?.id || sig?.sale_id;
                if (targetSaleId) batchSignedMap.set(targetSaleId, sig);
              }
            }
            for (const [targetSaleId, sig] of expressBatchMap.entries()) {
              if (!targetSaleId || !pendingSyncSet.has(targetSaleId)) continue;
              const existing = batchSignedMap.get(targetSaleId);
              const existingHasSig = Boolean(existing?.signature_data || existing?.signed_at || existing?.sale_data?.signatureInfo?.signature_data);
              if (!existing || !existingHasSig) {
                batchSignedMap.set(targetSaleId, sig);
              }
            }

            if (batchSignedMap.size > 0) {
              const localSales = getLocalData('sales');
              let updatedLocal = [...localSales];
              let updatedClientsCache: any[] | null = null;

              for (const [targetSaleId, sig] of batchSignedMap.entries()) {
                const sigData = sig.signature_data || sig.sale_data?.signatureInfo?.signature_data || sig.sale_data?.signature_data;
                const sigAt = sig.signed_at || sig.sale_data?.signatureInfo?.signed_at || sig.sale_data?.signed_at;
                const sigIp = sig.signed_ip || sig.sale_data?.signatureInfo?.signed_ip || sig.sale_data?.signed_ip;
                const sigPhoto = sig.client_photo || sig.sale_data?.client_photo || sig.sale_data?.signatureInfo?.client_photo || sig.sale_data?.client?.foto_cliente_url;
                const sigPhotoAt = sig.client_photo_captured_at || sig.sale_data?.client_photo_captured_at || sig.sale_data?.signatureInfo?.client_photo_captured_at || sig.sale_data?.client?.foto_cliente_capturada_em;

                const rowToUpdate = dataById.get(targetSaleId);
                const cloudToUpdate = cloudSalesMap.get(targetSaleId);
                const pubFreq = normalizeInstallmentFrequency(sig.sale_data?.sale?.installment_frequency);
                const pubFirstDate = sig.sale_data?.sale?.first_installment_date;
                const pubInstCount = Math.round(Number(sig.sale_data?.sale?.installments || 0));

                if (pubInstCount > 1 && !isExplicitSingleInstallmentOverride(targetSaleId)) {
                  if (rowToUpdate && Number(rowToUpdate.installments || 1) <= 1) rowToUpdate.installments = pubInstCount;
                  if (cloudToUpdate && Number(cloudToUpdate.installments || 1) <= 1) cloudToUpdate.installments = pubInstCount;
                  updatedLocal = updatedLocal.map(s => s.id === targetSaleId && Number(s.installments || 1) <= 1 ? { ...s, installments: pubInstCount } : s);
                }

                if (pubFreq && (pubFreq === 'Semanal' || pubFreq === 'Quinzenal')) {
                  saveStoredInstallmentFrequency(targetSaleId, pubFreq, false);
                  if (rowToUpdate && !isExplicitMensalOverride(targetSaleId)) rowToUpdate.installment_frequency = pubFreq;
                  if (cloudToUpdate && !isExplicitMensalOverride(targetSaleId)) cloudToUpdate.installment_frequency = pubFreq;
                  updatedLocal = updatedLocal.map(s => s.id === targetSaleId && !isExplicitMensalOverride(targetSaleId) ? { ...s, installment_frequency: pubFreq, first_installment_date: s.first_installment_date || pubFirstDate } : s);
                }

                if (sigData || sigAt || sigPhoto) {
                  for (const targetObj of [rowToUpdate, cloudToUpdate]) {
                    if (!targetObj) continue;
                    if (sigData) targetObj.signature_data = sigData;
                    if (sigAt) targetObj.signed_at = sigAt;
                    if (sigIp) targetObj.signed_ip = sigIp;
                    if (sigPhoto) targetObj.client_photo = sigPhoto;
                    if (sigPhotoAt) targetObj.client_photo_captured_at = sigPhotoAt;
                  }

                  updatedLocal = updatedLocal.map(s => s.id === targetSaleId ? {
                    ...s,
                    ...(sigData ? { signature_data: sigData } : {}),
                    ...(sigAt ? { signed_at: sigAt } : {}),
                    ...(sigIp ? { signed_ip: sigIp } : {}),
                    ...(sigPhoto ? { client_photo: sigPhoto } : {}),
                    ...(sigPhotoAt ? { client_photo_captured_at: sigPhotoAt } : {}),
                  } : s);

                  if (sigPhoto && (rowToUpdate?.client_id || cloudToUpdate?.client_id || sig.sale_data?.client?.id)) {
                    const targetClientId = rowToUpdate?.client_id || cloudToUpdate?.client_id || sig.sale_data?.client?.id;
                    const localClients = updatedClientsCache || getLocalData('clients');
                    const matchingClient = localClients.find((c: any) => c.id === targetClientId);
                    if (matchingClient && !matchingClient.foto_cliente_url) {
                      updatedClientsCache = localClients.map((c: any) =>
                        c.id === targetClientId
                          ? { ...c, foto_cliente_url: sigPhoto, foto_cliente_capturada_em: sigPhotoAt || sigAt || new Date().toISOString() }
                          : c
                      );
                    }
                  }

                  if (sigData || sigAt) {
                    const healPayload: Record<string, any> = {
                      ...(sigData ? { signature_data: sigData } : {}),
                      ...(sigAt ? { signed_at: sigAt } : {}),
                      ...(sigIp ? { signed_ip: sigIp } : {}),
                      ...(sigPhoto ? { client_photo: sigPhoto } : {}),
                      ...(sigPhotoAt ? { client_photo_captured_at: sigPhotoAt } : {}),
                    };
                    void supabase.from('sales').update(healPayload).eq('id', targetSaleId);
                  }
                }

                const sigPromCfg = sig.sale_data?.promissoryConfig || sig.sale_data?.sale?.promissory_config;
                const sigSnap = sig.sale_data?.formalizationSnapshot || sig.sale_data?.sale?.formalization_snapshot;
                const sigHist = sig.sale_data?.formalizationHistory || sig.sale_data?.sale?.formalization_history;
                const sigVer = sig.sale_data?.documentVersion || sig.sale_data?.sale?.document_version;
                if (sigPromCfg || sigSnap || sigHist || sigVer) {
                  for (const targetObj of [rowToUpdate, cloudToUpdate]) {
                    if (!targetObj) continue;
                    if (sigPromCfg) targetObj.promissory_config = sigPromCfg;
                    if (sigVer) targetObj.document_version = sigVer;
                    if (sigSnap) targetObj.formalization_snapshot = sigSnap;
                    if (sigHist) targetObj.formalization_history = sigHist;
                  }
                  updatedLocal = updatedLocal.map(s => s.id === targetSaleId ? {
                    ...s,
                    ...(sigPromCfg ? { promissory_config: sigPromCfg } : {}),
                    ...(sigVer ? { document_version: sigVer } : {}),
                    ...(sigSnap ? { formalization_snapshot: sigSnap } : {}),
                    ...(sigHist ? { formalization_history: sigHist } : {}),
                  } : s);
                  if (sigPromCfg) saveStoredPromissoryConfig(targetSaleId, sigPromCfg);
                  saveStoredFormalizationState(targetSaleId, {
                    ...(sigVer ? { document_version: sigVer } : {}),
                    ...(sigSnap ? { formalization_snapshot: sigSnap } : {}),
                    ...(sigHist ? { formalization_history: sigHist } : {}),
                    ...(sigPromCfg ? { promissory_config: sigPromCfg } : {}),
                  });
                }
              }

              if (updatedClientsCache) {
                setLocalData('clients', updatedClientsCache, true);
              }
              setLocalData('sales', updatedLocal, true);
            }
          } catch (e) {
            console.error("Signature/Payment sync error:", e);
          }
        }
        // -----------------------------
        
        // Merge Supabase rows with local fallback cache
        const deletedSet = new Set(getLocalDeletedIds('sales'));
        const localData = getLocalData('sales');
        const finalLocalMap = new Map<string, any>(localData.map((item: any) => [item.id, item]));
        
        // 1. Start with database items and enrich them with cloud & local data (canonical)
        const enrichedFromDb = (data || [])
          .filter(row => row && row.id && !deletedSet.has(row.id))
          .map(row => {
            const localItem = finalLocalMap.get(row.id);
            const cloudItem = cloudSalesMap.get(row.id);
            const parsePay = (val: any): Record<string, any> => {
              if (!val) return {};
              try {
                const parsed = typeof val === 'string' ? JSON.parse(val || '{}') : val;
                return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
              } catch {
                return {};
              }
            };
            const extractPayVal = (val: any) =>
              val && typeof val === 'object' ? (val.paid === false ? 0 : Number(val.amount) || 0) : Number(val) || 0;

            const rowCust = parsePay(row.custom_payments);
            const cloudCust = parsePay(cloudItem?.custom_payments);
            const localCust = parsePay(localItem?.custom_payments);
            const hasRowCustData = Object.keys(rowCust).length > 0;
            const hasCloudCustData = Object.keys(cloudCust).length > 0;
            const hasLocalCustData = Object.keys(localCust).length > 0;

            const localTimeMs = localItem?.updated_at ? new Date(localItem.updated_at).getTime() : 0;
            const rowTimeMs = row.updated_at ? new Date(row.updated_at).getTime() : 0;
            const cloudTimeMs = cloudItem?.updated_at ? new Date(cloudItem.updated_at).getTime() : 0;
            const isRowNewer = rowTimeMs > localTimeMs + 500 && rowTimeMs >= cloudTimeMs;
            const isCloudNewer = cloudTimeMs > localTimeMs + 500 && cloudTimeMs > rowTimeMs;
            const isLocalNewer = localTimeMs > Math.max(rowTimeMs, cloudTimeMs) + 500;

            const instPaid = isLocalNewer && localItem?.installments_paid !== undefined && localItem?.installments_paid !== null
              ? localItem.installments_paid
              : isCloudNewer && cloudItem?.installments_paid !== undefined && cloudItem?.installments_paid !== null
              ? cloudItem.installments_paid
              : isRowNewer && row.installments_paid !== undefined && row.installments_paid !== null
              ? row.installments_paid
              : (localItem?.installments_paid ?? cloudItem?.installments_paid ?? row.installments_paid ?? 0);
            
            let customPayments = row.custom_payments || cloudItem?.custom_payments || localItem?.custom_payments;
            try {
              const mergedCust: Record<string, any> = {};
              const allKeys = Array.from(new Set([...Object.keys(rowCust), ...Object.keys(cloudCust), ...Object.keys(localCust)]));
              const isCloudNewerThanLocal = cloudTimeMs > localTimeMs + 500;
              const isLocalNewerThanCloud = localTimeMs > cloudTimeMs + 500;
              for (const key of allKeys) {
                const hasR = Object.prototype.hasOwnProperty.call(rowCust, key);
                const hasC = Object.prototype.hasOwnProperty.call(cloudCust, key);
                const hasL = Object.prototype.hasOwnProperty.call(localCust, key);
                const rVal = extractPayVal(rowCust[key]);
                const cVal = extractPayVal(cloudCust[key]);
                const lVal = extractPayVal(localCust[key]);
                if (isLocalNewer) {
                  mergedCust[key] = hasL ? lVal : (hasC ? cVal : rVal);
                } else if (isCloudNewer) {
                  mergedCust[key] = hasC ? cVal : (hasR ? rVal : lVal);
                } else if (isRowNewer) {
                  if (hasRowCustData && hasR) {
                    mergedCust[key] = rVal;
                  } else if (isCloudNewerThanLocal && hasCloudCustData && hasC) {
                    mergedCust[key] = cVal;
                  } else if (isLocalNewerThanCloud && hasLocalCustData && hasL) {
                    mergedCust[key] = lVal;
                  } else {
                    mergedCust[key] = Math.max(rVal, cVal, lVal);
                  }
                } else {
                  mergedCust[key] = Math.max(rVal, cVal, lVal);
                }
              }
              if (Object.keys(mergedCust).length > 0 || row.custom_payments !== undefined || cloudItem?.custom_payments !== undefined || localItem?.custom_payments !== undefined) {
                customPayments = JSON.stringify(mergedCust);
                if (typeof window !== 'undefined' && Object.keys(mergedCust).length > 0) {
                  safeSetLocalStorage(`inst_payments_${row.id}`, customPayments);
                  primeCachedLocalJson(`inst_payments_${row.id}`, customPayments, mergedCust);
                }
              }
            } catch (e) {}

            const cloudTime = getSaleTimestamp(cloudItem);
            const localTime = getSaleTimestamp(localItem);
            const rowTime = getSaleTimestamp(row);
            const orderedSources = [
              { item: cloudItem, time: cloudTime, prio: 1 },
              { item: localItem, time: localTime, prio: 2 },
              { item: row, time: rowTime, prio: 3 }
            ]
              .filter(s => Boolean(s.item))
              .sort((a, b) => (a.time !== b.time ? a.time - b.time : a.prio - b.prio));

            const combinedByTime: any = {};
            for (const s of orderedSources) {
              Object.assign(combinedByTime, s.item);
            }

            const instFreq = resolveBestInstallmentFrequency(
              row.id,
              cloudItem?.installment_frequency,
              localItem?.installment_frequency,
              row.installment_frequency
            );
            if (instFreq === 'Semanal' || instFreq === 'Quinzenal') {
              saveStoredInstallmentFrequency(row.id, instFreq, false);
            }

            const resolvedInstCount = resolveBestInstallments(row.id, cloudItem, localItem, row);
            if (resolvedInstCount > 1) {
              saveStoredInstallmentCount(row.id, resolvedInstCount, false);
            }

            const newestSourceWithFirstDate = [...orderedSources].reverse().find(s => Boolean(s.item?.first_installment_date));
            const firstInstDate = newestSourceWithFirstDate?.item?.first_installment_date || localItem?.first_installment_date || cloudItem?.first_installment_date || row.first_installment_date;

            const signatureData = pickBestSaleSignature(row, cloudItem, localItem);
            const signedAt = row.signed_at || cloudItem?.signed_at || localItem?.signed_at;
            const signedIp = row.signed_ip || cloudItem?.signed_ip || localItem?.signed_ip;

            const storedPromCfg = getStoredPromissoryConfig(row.id);
            const storedForm = getStoredFormalizationState(row.id);
            const resolvedPromCfg = combinedByTime.promissory_config || storedPromCfg || storedForm?.promissory_config;
            const resolvedDocVersion = combinedByTime.document_version || storedForm?.document_version || 1;
            const resolvedFormSnapshot = combinedByTime.formalization_snapshot || storedForm?.formalization_snapshot;
            const resolvedFormHistory = combinedByTime.formalization_history || storedForm?.formalization_history;

            return {
              ...combinedByTime,
              items: (Array.isArray(combinedByTime.items) && combinedByTime.items.length > 0
                ? combinedByTime.items
                : (Array.isArray(row.items) && row.items.length > 0 ? row.items : (cloudItem?.items || localItem?.items || []))),
              signature_data: signatureData,
              signed_at: signedAt,
              signed_ip: signedIp,
              installments: resolvedInstCount,
              installments_paid: instPaid,
              custom_payments: customPayments,
              installment_frequency: instFreq,
              first_installment_date: firstInstDate,
              ...(resolvedPromCfg ? { promissory_config: resolvedPromCfg } : {}),
              document_version: resolvedDocVersion,
              ...(resolvedFormSnapshot ? { formalization_snapshot: resolvedFormSnapshot } : {}),
              ...(resolvedFormHistory ? { formalization_history: resolvedFormHistory } : {})
            };
          });

        // 2. Add cloud-only and local-only items (those not yet in the database, e.g. RLS fallbacks)
        const existingDbIds = new Set(enrichedFromDb.map(d => d.id));
        const cloudOnly = cloudSales
          .filter(c => c && c.id && !deletedSet.has(c.id) && !existingDbIds.has(c.id))
          .map(c => {
            const localItem = finalLocalMap.get(c.id);
            const cTime = getSaleTimestamp(c);
            const lTime = getSaleTimestamp(localItem);
            const merged = localItem
              ? (lTime > cTime ? { ...c, ...localItem } : { ...localItem, ...c })
              : c;
            const freq = resolveBestInstallmentFrequency(c.id, c.installment_frequency, localItem?.installment_frequency);
            const instCount = resolveBestInstallments(c.id, c, localItem);
            if (instCount > 1) saveStoredInstallmentCount(c.id, instCount, false);
            const firstDate = (lTime > cTime ? localItem?.first_installment_date : c.first_installment_date) || c.first_installment_date || localItem?.first_installment_date;

            const parseCloudPay = (val: any): Record<string, any> => {
              if (!val) return {};
              try {
                const p = typeof val === 'string' ? JSON.parse(val || '{}') : val;
                return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
              } catch {
                return {};
              }
            };
            const extractVal = (val: any) =>
              val && typeof val === 'object' ? (val.paid === false ? 0 : Number(val.amount) || 0) : Number(val) || 0;
            const cCust = parseCloudPay(c.custom_payments);
            const lCust = parseCloudPay(localItem?.custom_payments);
            const mergedCust: Record<string, any> = {};
            const allKeys = Array.from(new Set([...Object.keys(cCust), ...Object.keys(lCust)]));
            const isCNewer = cTime > lTime + 500;
            const isLNewer = lTime > cTime + 500;
            for (const key of allKeys) {
              const hasC = Object.prototype.hasOwnProperty.call(cCust, key);
              const hasL = Object.prototype.hasOwnProperty.call(lCust, key);
              const cVal = extractVal(cCust[key]);
              const lVal = extractVal(lCust[key]);
              if (isLNewer) mergedCust[key] = hasL ? lVal : cVal;
              else if (isCNewer) mergedCust[key] = hasC ? cVal : lVal;
              else mergedCust[key] = Math.max(cVal, lVal);
            }
            const resolvedCustomPayments =
              Object.keys(mergedCust).length > 0 ? JSON.stringify(mergedCust) : merged.custom_payments;
            if (typeof window !== 'undefined' && Object.keys(mergedCust).length > 0 && resolvedCustomPayments) {
              safeSetLocalStorage(`inst_payments_${c.id}`, resolvedCustomPayments);
              primeCachedLocalJson(`inst_payments_${c.id}`, resolvedCustomPayments, mergedCust);
            }
            const resolvedInstPaid = isLNewer && localItem?.installments_paid !== undefined
              ? localItem.installments_paid
              : isCNewer && c.installments_paid !== undefined
              ? c.installments_paid
              : (merged.installments_paid ?? Math.max(Number(c.installments_paid || 0), Number(localItem?.installments_paid || 0)));

            return {
              ...merged,
              signature_data: pickBestSaleSignature(c, localItem),
              signed_at: c.signed_at || localItem?.signed_at || merged.signed_at,
              signed_ip: c.signed_ip || localItem?.signed_ip || merged.signed_ip,
              installments: instCount,
              installments_paid: resolvedInstPaid,
              ...(resolvedCustomPayments !== undefined ? { custom_payments: resolvedCustomPayments } : {}),
              installment_frequency: freq,
              first_installment_date: firstDate
            };
          });
        const cloudAndDbIds = new Set([...Array.from(existingDbIds), ...cloudOnly.map(c => c.id)]);
        const localOnly = localData.filter(l => l && l.id && !deletedSet.has(l.id) && !cloudAndDbIds.has(l.id));
        const mergedData = [...enrichedFromDb, ...cloudOnly, ...localOnly].sort((a: any, b: any) => {
          const dateA = new Date(a?.sale_date || a?.created_at || 0).getTime();
          const dateB = new Date(b?.sale_date || b?.created_at || 0).getTime();
          if (dateB !== dateA) return dateB - dateA;
          const updA = getSaleTimestamp(a);
          const updB = getSaleTimestamp(b);
          return updB - updA;
        });

        const normalizeSalesList = (items: any[]) => {
          return (items || []).map((s: any) => normalizeKnownSaleRecord(s));
        };

        const normalizedMerged = normalizeSalesList(mergedData);
        setLocalData('sales', normalizedMerged, true);
        return normalizedMerged as Sale[];
      } catch (err: any) {
        notifyOffline(err);
        const localList = getLocalData('sales') as Sale[];
        return (localList || []).map((s: any) => normalizeKnownSaleRecord(s));
      }
      }, { ttlMs: 4000, bypassCache: options?.bypassCache });
    },
    create: async (data: Omit<Sale, 'id'>) => {
      const id = generateId();
      const nowIso = new Date().toISOString();
      
      const validFrequencies = ['Semanal', 'Quinzenal', 'Mensal'];
      let freq: any = data.installment_frequency;
      if (typeof freq === 'string') {
        freq = freq.trim();
        if (freq.toLowerCase().startsWith('seman')) freq = 'Semanal';
        else if (freq.toLowerCase().startsWith('quinzen')) freq = 'Quinzenal';
        else if (freq.toLowerCase().startsWith('mens')) freq = 'Mensal';
      }
      if (!freq || !validFrequencies.includes(freq as any)) {
        freq = 'Mensal';
      }
      data.installment_frequency = freq as any;
      saveStoredInstallmentFrequency(id, freq, true);
      const explicitInstallments = Math.max(1, Math.round(Number(data.installments) || 1));
      data.installments = explicitInstallments;
      saveStoredInstallmentCount(id, explicitInstallments, true);
      
      if (data.promissory_config) {
        saveStoredPromissoryConfig(id, data.promissory_config);
      }
      if (data.document_version || data.formalization_snapshot || data.formalization_history) {
        saveStoredFormalizationState(id, {
          ...(data.document_version ? { document_version: data.document_version } : {}),
          ...(data.formalization_snapshot ? { formalization_snapshot: data.formalization_snapshot } : {}),
          ...(data.formalization_history ? { formalization_history: data.formalization_history } : {}),
          ...(data.promissory_config ? { promissory_config: data.promissory_config } : {}),
        });
      }

      // Separate client-only & JSONB-only nested objects to prevent Supabase sales schema mismatch warnings
      const {
        client,
        iphone,
        console: consoleObj,
        supplier,
        promissory_config: _promCfg,
        document_version: _docVer,
        formalization_snapshot: _formSnap,
        formalization_history: _formHist,
        ...cleanDataForDb
      } = data as any;
      const insertData = {
        ...cleanDataForDb,
        id,
        created_at: nowIso,
        updated_at: nowIso
      } as any;

      // Persist custom payments to local store if provided
      if (data.custom_payments && typeof window !== 'undefined') {
        try {
          const paymentsStr = typeof data.custom_payments === 'string' ? data.custom_payments : JSON.stringify(data.custom_payments);
          localStorage.setItem(`inst_payments_${id}`, paymentsStr);
        } catch (e) {}
      }

      // Remove any known missing columns to avoid query failures
      if (missingColumnsByTable['sales']) {
        for (const col of missingColumnsByTable['sales']) {
          if (col !== 'items') {
            delete insertData[col];
          }
        }
      }

      try {
        const userId = await getCurrentUserId();
        if (userId) {
          insertData.user_id = userId;
        }
        // 1. Create the sale with iterative missing-column fallback (handles 42703 & PGRST204)
        let newItem = { ...insertData };
        try {
          let payloadToInsert = { ...insertData };
          for (let attempt = 0; attempt < 20; attempt++) {
            const { data: resData, error: saleError } = await supabase.from('sales').insert(payloadToInsert).select().single();
            if (!saleError) {
              newItem = resData || payloadToInsert;
              break;
            }
            if (saleError.code === '23514' || saleError.message?.includes('installment_frequency')) {
              console.warn('DB constraint violation on insert installment_frequency, retrying insert with Mensal fallback...');
              payloadToInsert = { ...payloadToInsert, installment_frequency: 'Mensal' };
              continue;
            }
            if (saleError.code === '42703' || saleError.code === 'PGRST204' || saleError.message?.includes('column')) {
              const colName = extractMissingColumnName(saleError);
              if (colName && colName in payloadToInsert) {
                if (!missingColumnsByTable['sales']) missingColumnsByTable['sales'] = new Set();
                missingColumnsByTable['sales'].add(colName);
                delete payloadToInsert[colName];
                continue;
              }
            }
            newItem = { ...insertData };
            break;
          }
        } catch (dbErr: any) {
          console.warn('Database error in sales creation, using fallback', dbErr);
          newItem = { ...insertData };
        }
        
        // 2. Update item statuses to 'vendido'
        const saleItems = data.items || [];
        console.log('Updating items status:', saleItems);
        for (const item of saleItems) {
          if (item.type === 'iphone' && item.id) {
            try {
              console.log('Marking iphone as vendido:', item.id);
              await supabase.from('iphones').update({ status: 'vendido', updated_at: nowIso }).eq('id', item.id);
            } catch (e) {
              console.warn(`Failed to mark iphone ${item.id} as vendido:`, e);
            }
          } else if (item.type === 'console' && item.id) {
            try {
              console.log('Marking console as vendido:', item.id);
              await supabase.from('consoles').update({ status: 'vendido', updated_at: nowIso }).eq('id', item.id);
            } catch (e) {
              console.warn(`Failed to mark console ${item.id} as vendido:`, e);
            }
          } else if (item.type === 'accessory' && item.id) {
            try {
              console.log('Marking accessory as vendido:', item.id);
              await supabase.from('gifts').update({ status: 'vendido', updated_at: nowIso }).eq('id', item.id);
            } catch (e) {
              console.warn(`Failed to mark accessory ${item.id} as vendido:`, e);
            }
          } else if (item.type === 'product' && item.id) {
            try {
              console.log('Updating product stock/status on sale:', item.id);
              const prod = (getLocalData('products') || []).find((p: any) => p.id === item.id);
              const newQty = Math.max(0, (prod?.stock_quantity ?? 1) - (item.quantity || 1));
              const newStatus = newQty === 0 ? 'vendido' : 'disponivel';
              await supabase.from('products').update({ stock_quantity: newQty, status: newStatus, updated_at: nowIso }).eq('id', item.id);
            } catch (e) {
              console.warn(`Failed to update product ${item.id}:`, e);
            }
          }
        }

        // Keep local cache & cloudDb in sync (always preserve canonical installment_frequency/installments/first_installment_date even if Supabase fell back to Mensal on 23514)
        const localSales = getLocalData('sales');
        const localNewItem = { 
          ...newItem, 
          id,
          created_at: nowIso,
          updated_at: nowIso,
          installments: Number(data.installments) || Number(newItem.installments) || 1,
          installment_frequency: freq,
          first_installment_date: data.first_installment_date ?? newItem.first_installment_date, 
          installments_paid: data.installments_paid || 0,
          custom_payments: data.custom_payments,
          items: data.items,
          ...(data.promissory_config ? { promissory_config: data.promissory_config } : {}),
          document_version: data.document_version || 1,
          ...(data.formalization_snapshot ? { formalization_snapshot: data.formalization_snapshot } : {}),
          ...(data.formalization_history ? { formalization_history: data.formalization_history } : {})
        };
        setLocalData('sales', [...localSales, localNewItem]);

        const localIphones = getLocalData('iphones');
        const localConsoles = getLocalData('consoles');
        const localGifts = getLocalData('gifts');
        const localProducts = getLocalData('products');
        let updatedIphones = [...localIphones];
        let updatedConsoles = [...localConsoles];
        let updatedGifts = [...localGifts];
        let updatedProducts = [...localProducts];

        for (const item of saleItems) {
          if (item.type === 'iphone' && item.id) {
            updatedIphones = updatedIphones.map(i => i.id === item.id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
          } else if (item.type === 'console' && item.id) {
            updatedConsoles = updatedConsoles.map(c => c.id === item.id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
          } else if (item.type === 'accessory' && item.id) {
            updatedGifts = updatedGifts.map(g => g.id === item.id ? { ...g, status: 'vendido', updated_at: nowIso } : g);
          } else if (item.type === 'product' && item.id) {
            updatedProducts = updatedProducts.map(p => {
              if (p.id === item.id) {
                const newQty = Math.max(0, (p.stock_quantity ?? 1) - (item.quantity || 1));
                const nextProd = { ...p, stock_quantity: newQty, status: newQty === 0 ? 'vendido' : 'disponivel', updated_at: nowIso };
                cloudApi.updateItem('products', p.id, nextProd).catch(() => {});
                return nextProd;
              }
              return p;
            });
          }
        }

        if (data.iphone_id) {
          updatedIphones = updatedIphones.map(i => i.id === data.iphone_id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
        }
        if (data.console_id) {
          updatedConsoles = updatedConsoles.map(c => c.id === data.console_id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
        }
        if (data.product_id) {
          updatedProducts = updatedProducts.map(p => {
            if (p.id === data.product_id) {
              const nextProd = { ...p, stock_quantity: 0, status: 'vendido', updated_at: nowIso };
              cloudApi.updateItem('products', p.id, nextProd).catch(() => {});
              return nextProd;
            }
            return p;
          });
        }

        setLocalData('iphones', updatedIphones);
        setLocalData('consoles', updatedConsoles);
        setLocalData('gifts', updatedGifts);
        setLocalData('products', updatedProducts);
        
        notifyDataMutation('sales', 'create', localNewItem);
        await Promise.race([
          cloudApi.upsertItem('sales', localNewItem).catch(err => console.warn('[Cloud Upsert Sale] Warn:', err)),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
        return localNewItem as Sale;
      } catch (err: any) {
        notifyOffline(err);
        const newItem = { ...data, id, created_at: nowIso, updated_at: nowIso } as Sale;
        
        // Save sale locally
        const localSales = getLocalData('sales');
        setLocalData('sales', [...localSales, newItem]);

        // Update status locally for all sale items
        const saleItems = data.items || [];
        const localIphones = getLocalData('iphones');
        const localConsoles = getLocalData('consoles');
        const localGifts = getLocalData('gifts');
        const localProducts = getLocalData('products');
        let updatedIphones = [...localIphones];
        let updatedConsoles = [...localConsoles];
        let updatedGifts = [...localGifts];
        let updatedProducts = [...localProducts];

        for (const item of saleItems) {
          if (item.type === 'iphone' && item.id) {
            updatedIphones = updatedIphones.map(i => i.id === item.id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
          } else if (item.type === 'console' && item.id) {
            updatedConsoles = updatedConsoles.map(c => c.id === item.id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
          } else if (item.type === 'accessory' && item.id) {
            updatedGifts = updatedGifts.map(g => g.id === item.id ? { ...g, status: 'vendido', updated_at: nowIso } : g);
          } else if (item.type === 'product' && item.id) {
            updatedProducts = updatedProducts.map(p => {
              if (p.id === item.id) {
                const newQty = Math.max(0, (p.stock_quantity ?? 1) - (item.quantity || 1));
                const nextProd = { ...p, stock_quantity: newQty, status: newQty === 0 ? 'vendido' : 'disponivel', updated_at: nowIso };
                cloudApi.updateItem('products', p.id, nextProd).catch(() => {});
                return nextProd;
              }
              return p;
            });
          }
        }

        if (data.iphone_id) {
          updatedIphones = updatedIphones.map(i => i.id === data.iphone_id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
        }
        if (data.console_id) {
          updatedConsoles = updatedConsoles.map(c => c.id === data.console_id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
        }
        if (data.product_id) {
          updatedProducts = updatedProducts.map(p => {
            if (p.id === data.product_id) {
              const nextProd = { ...p, stock_quantity: 0, status: 'vendido', updated_at: nowIso };
              cloudApi.updateItem('products', p.id, nextProd).catch(() => {});
              return nextProd;
            }
            return p;
          });
        }

        setLocalData('iphones', updatedIphones);
        setLocalData('consoles', updatedConsoles);
        setLocalData('gifts', updatedGifts);
        setLocalData('products', updatedProducts);

        notifyDataMutation('sales', 'create', newItem);
        await Promise.race([
          cloudApi.upsertItem('sales', newItem).catch(err => console.warn('[Cloud Upsert Sale] Warn:', err)),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
        return newItem;
      }
    },
    update: async (id: string, data: Partial<Sale>) => {
      const nowIso = new Date().toISOString();
      const validFrequencies = ['Semanal', 'Quinzenal', 'Mensal'];
      if ('installment_frequency' in data) {
        let freq: any = data.installment_frequency;
        if (typeof freq === 'string') {
          freq = freq.trim();
          if (freq.toLowerCase().startsWith('seman')) freq = 'Semanal';
          else if (freq.toLowerCase().startsWith('quinzen')) freq = 'Quinzenal';
          else if (freq.toLowerCase().startsWith('mens')) freq = 'Mensal';
        }
        if (!freq || !validFrequencies.includes(freq as any)) {
          freq = 'Mensal';
        }
        data.installment_frequency = freq as any;
        saveStoredInstallmentFrequency(id, freq, true);
      }
      if ('installments' in data) {
        const explicitInstallments = Math.max(1, Math.round(Number(data.installments) || 1));
        data.installments = explicitInstallments;
        saveStoredInstallmentCount(id, explicitInstallments, true);
      }

      // Persist custom payments to local store & smartCache if provided
      if (data.custom_payments && typeof window !== 'undefined') {
        try {
          const paymentsStr = typeof data.custom_payments === 'string' ? data.custom_payments : JSON.stringify(data.custom_payments);
          safeSetLocalStorage(`inst_payments_${id}`, paymentsStr);
          primeCachedLocalJson(`inst_payments_${id}`, paymentsStr);
        } catch (e) {}
      }

      try {
        const userId = await getCurrentUserId();
        // Get old sale to check if iphone_id or console_id changed
        let oldSale;
        try {
          let oldSaleQuery = supabase.from('sales').select('iphone_id, console_id').eq('id', id);
          const { data: fetchOldSale, error: getError } = await oldSaleQuery.single();
          if (getError) throw getError;
          oldSale = fetchOldSale;
        } catch (e) {
          // Fallback to local cache for oldSale
          const localSales = getLocalData('sales');
          oldSale = localSales.find(s => s.id === id) || { iphone_id: null, console_id: null };
        }

        if (data.iphone_id && oldSale.iphone_id !== data.iphone_id) {
          // Revert old iPhone status
          if (oldSale.iphone_id) {
            try {
              await supabase.from('iphones').update({ status: 'disponivel', updated_at: nowIso }).eq('id', oldSale.iphone_id);
            } catch (e) {
              console.warn('Could not revert iPhone status in DB:', e);
            }
          }
          // Update new iPhone status
          try {
            await supabase.from('iphones').update({ status: 'vendido', updated_at: nowIso }).eq('id', data.iphone_id);
          } catch (e) {
            console.warn('Could not update iPhone status in DB:', e);
          }
        }

        if (data.console_id && oldSale.console_id !== data.console_id) {
          // Revert old Console status
          if (oldSale.console_id) {
            try {
              await supabase.from('consoles').update({ status: 'disponivel', updated_at: nowIso }).eq('id', oldSale.console_id);
            } catch (e) {
              console.warn('Could not revert Console status in DB:', e);
            }
          }
          // Update new Console status
          try {
            await supabase.from('consoles').update({ status: 'vendido', updated_at: nowIso }).eq('id', data.console_id);
          } catch (e) {
            console.warn('Could not update Console status in DB:', e);
          }
        }

        if (data.promissory_config) {
          saveStoredPromissoryConfig(id, data.promissory_config);
        }
        if (data.document_version || data.formalization_snapshot || data.formalization_history || data.promissory_config) {
          saveStoredFormalizationState(id, {
            ...(data.document_version ? { document_version: data.document_version } : {}),
            ...(data.formalization_snapshot ? { formalization_snapshot: data.formalization_snapshot } : {}),
            ...(data.formalization_history ? { formalization_history: data.formalization_history } : {}),
            ...(data.promissory_config ? { promissory_config: data.promissory_config } : {}),
          });
        }

        // Separate client-only & JSONB-only nested objects to prevent schema mismatch warnings
        const {
          client,
          iphone,
          console: consoleObj,
          supplier,
          promissory_config: _updPromCfg,
          document_version: _updDocVer,
          formalization_snapshot: _updFormSnap,
          formalization_history: _updFormHist,
          ...cleanDataForDb
        } = data as any;
        cleanDataForDb.updated_at = nowIso;

        // Ensure date fields are properly formatted or null
        if (cleanDataForDb.first_installment_date === "") {
          cleanDataForDb.first_installment_date = null;
        }

        // Remove any known missing columns to avoid query failures
        if (missingColumnsByTable['sales']) {
          for (const col of missingColumnsByTable['sales']) {
            delete cleanDataForDb[col];
          }
        }

        try {
          let payloadToUpdate = { ...cleanDataForDb };
          for (let attempt = 0; attempt < 20; attempt++) {
            const { error } = await supabase.from('sales').update(payloadToUpdate).eq('id', id);
            if (!error) break;
            if (error.code === '23514' || error.message?.includes('installment_frequency')) {
              console.warn('DB constraint error on installment_frequency, retrying with Mensal for DB...');
              payloadToUpdate = { ...payloadToUpdate, installment_frequency: 'Mensal' };
              continue;
            }
            if (error.code === '42703' || error.code === 'PGRST204' || error.message?.includes('column')) {
              const colName = extractMissingColumnName(error);
              if (colName && colName in payloadToUpdate) {
                if (!missingColumnsByTable['sales']) missingColumnsByTable['sales'] = new Set();
                missingColumnsByTable['sales'].add(colName);
                delete payloadToUpdate[colName];
                continue;
              }
            }
            console.warn('Failed to update sale in Supabase:', error);
            break;
          }
        } catch (dbErr) {
          console.warn('Failed to update sale in Supabase, continuing with local updates:', dbErr);
        }

        // Keep public_sales financial terms synchronized if a public signature link already exists
        if (
          'installments' in data ||
          'installment_frequency' in data ||
          'first_installment_date' in data ||
          'down_payment' in data ||
          'sell_price' in data ||
          'promissory_config' in data ||
          'document_version' in data ||
          'formalization_snapshot' in data ||
          'formalization_history' in data
        ) {
          Promise.resolve(
            supabase
              .from('public_sales')
              .select('*')
              .eq('id', id)
              .maybeSingle()
          ).then(async ({ data: pubRow }) => {
            if (pubRow && pubRow.sale_data && typeof pubRow.sale_data === 'object') {
              const existingSigInfo = pubRow.sale_data.signatureInfo || undefined;
              const updatedSaleData = {
                ...pubRow.sale_data,
                ...(existingSigInfo ? { signatureInfo: existingSigInfo } : {}),
                ...(data.promissory_config !== undefined ? { promissoryConfig: data.promissory_config } : {}),
                ...(data.document_version !== undefined ? { documentVersion: data.document_version } : {}),
                ...(data.formalization_snapshot !== undefined ? { formalizationSnapshot: data.formalization_snapshot } : {}),
                ...(data.formalization_history !== undefined ? { formalizationHistory: data.formalization_history } : {}),
                sale: {
                  ...(pubRow.sale_data.sale || {}),
                  ...(data.sell_price !== undefined ? { sell_price: data.sell_price } : {}),
                  ...(data.down_payment !== undefined ? { down_payment: data.down_payment } : {}),
                  ...(data.installments !== undefined ? { installments: data.installments } : {}),
                  ...(data.installment_frequency !== undefined ? { installment_frequency: data.installment_frequency } : {}),
                  ...(data.first_installment_date !== undefined ? { first_installment_date: data.first_installment_date } : {}),
                  ...(data.sale_date !== undefined ? { sale_date: data.sale_date } : {}),
                  ...(data.promissory_config !== undefined ? { promissory_config: data.promissory_config } : {}),
                  ...(data.document_version !== undefined ? { document_version: data.document_version } : {}),
                  ...(data.formalization_snapshot !== undefined ? { formalization_snapshot: data.formalization_snapshot } : {}),
                  ...(data.formalization_history !== undefined ? { formalization_history: data.formalization_history } : {})
                }
              };
              const preservedSigData =
                (pubRow.signature_data && pubRow.signature_data !== '[truncated]' ? pubRow.signature_data : undefined) ||
                existingSigInfo?.signature_data ||
                (data.signature_data && data.signature_data !== '[truncated]' ? data.signature_data : undefined);
              await supabase.from('public_sales').update({
                sale_data: updatedSaleData,
                ...(preservedSigData ? { signature_data: preservedSigData } : {}),
                ...(pubRow.signed_at || existingSigInfo?.signed_at ? { signed_at: pubRow.signed_at || existingSigInfo?.signed_at } : {}),
                ...(pubRow.signed_ip || existingSigInfo?.signed_ip ? { signed_ip: pubRow.signed_ip || existingSigInfo?.signed_ip } : {}),
                ...(pubRow.client_name || existingSigInfo?.client_name ? { client_name: pubRow.client_name || existingSigInfo?.client_name } : {}),
                updated_at: nowIso
              }).eq('id', id);
            }
          }).catch(() => {});
        }

        // Keep local cache in sync with full merged record
        const localSales = getLocalData('sales');
        const existingLocalSale = localSales.find(item => item.id === id) || {};
        const mergedLocalSale = { ...existingLocalSale, ...data, id, updated_at: nowIso };
        setLocalData('sales', localSales.some(item => item.id === id)
          ? localSales.map(item => item.id === id ? mergedLocalSale : item)
          : [...localSales, mergedLocalSale]);

        if (data.items && Array.isArray(data.items)) {
          const localIphones = getLocalData('iphones');
          const localConsoles = getLocalData('consoles');
          const localGifts = getLocalData('gifts');
          let updatedIphones = [...localIphones];
          let updatedConsoles = [...localConsoles];
          let updatedGifts = [...localGifts];

          const oldItems = oldSale?.items && Array.isArray(oldSale.items) ? oldSale.items : [];
          const newItems = data.items;

          for (const oldItem of oldItems) {
            if (!newItems.some((ni: any) => ni.id === oldItem.id)) {
              if (oldItem.type === 'iphone' && oldItem.id) {
                try { supabase.from('iphones').update({ status: 'disponivel', updated_at: nowIso }).eq('id', oldItem.id); } catch(e){}
                updatedIphones = updatedIphones.map(i => i.id === oldItem.id ? { ...i, status: 'disponivel', updated_at: nowIso } : i);
              } else if (oldItem.type === 'console' && oldItem.id) {
                try { supabase.from('consoles').update({ status: 'disponivel', updated_at: nowIso }).eq('id', oldItem.id); } catch(e){}
                updatedConsoles = updatedConsoles.map(c => c.id === oldItem.id ? { ...c, status: 'disponivel', updated_at: nowIso } : c);
              } else if (oldItem.type === 'accessory' && oldItem.id) {
                try { supabase.from('gifts').update({ status: 'disponivel', updated_at: nowIso }).eq('id', oldItem.id); } catch(e){}
                updatedGifts = updatedGifts.map(g => g.id === oldItem.id ? { ...g, status: 'disponivel', updated_at: nowIso } : g);
              }
            }
          }

          for (const newItem of newItems) {
            if (newItem.type === 'iphone' && newItem.id) {
              try { supabase.from('iphones').update({ status: 'vendido', updated_at: nowIso }).eq('id', newItem.id); } catch(e){}
              updatedIphones = updatedIphones.map(i => i.id === newItem.id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
            } else if (newItem.type === 'console' && newItem.id) {
              try { supabase.from('consoles').update({ status: 'vendido', updated_at: nowIso }).eq('id', newItem.id); } catch(e){}
              updatedConsoles = updatedConsoles.map(c => c.id === newItem.id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
            } else if (newItem.type === 'accessory' && newItem.id) {
              try { supabase.from('gifts').update({ status: 'vendido', updated_at: nowIso }).eq('id', newItem.id); } catch(e){}
              updatedGifts = updatedGifts.map(g => g.id === newItem.id ? { ...g, status: 'vendido', updated_at: nowIso } : g);
            }
          }

          setLocalData('iphones', updatedIphones);
          setLocalData('consoles', updatedConsoles);
          setLocalData('gifts', updatedGifts);
        }

        if (data.iphone_id && oldSale.iphone_id !== data.iphone_id) {
          const localIphones = getLocalData('iphones');
          let updatedIphones = [...localIphones];
          if (oldSale.iphone_id) {
            updatedIphones = updatedIphones.map(i => i.id === oldSale.iphone_id ? { ...i, status: 'disponivel', updated_at: nowIso } : i);
          }
          updatedIphones = updatedIphones.map(i => i.id === data.iphone_id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
          setLocalData('iphones', updatedIphones);
        }

        if (data.console_id && oldSale.console_id !== data.console_id) {
          const localConsoles = getLocalData('consoles');
          let updatedConsoles = [...localConsoles];
          if (oldSale.console_id) {
            updatedConsoles = updatedConsoles.map(c => c.id === oldSale.console_id ? { ...c, status: 'disponivel', updated_at: nowIso } : c);
          }
          updatedConsoles = updatedConsoles.map(c => c.id === data.console_id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
          setLocalData('consoles', updatedConsoles);
        }

        notifyDataMutation('sales', 'update', mergedLocalSale);
        await Promise.race([
          cloudApi.upsertItem('sales', mergedLocalSale).catch(err => console.warn('[Cloud Update Sale] Warn:', err)),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      } catch (err: any) {
        // Fallback to local changes for ANY error to keep app functional
        console.warn('Global error in sales update, falling back to local storage:', err);
        const localSales = getLocalData('sales');
        const oldSale = localSales.find(s => s.id === id) || { iphone_id: null, console_id: null };
        
        if (data.items && Array.isArray(data.items)) {
          const localIphones = getLocalData('iphones');
          const localConsoles = getLocalData('consoles');
          const localGifts = getLocalData('gifts');
          let updatedIphones = [...localIphones];
          let updatedConsoles = [...localConsoles];
          let updatedGifts = [...localGifts];

          for (const newItem of data.items) {
            if (newItem.type === 'iphone' && newItem.id) {
              updatedIphones = updatedIphones.map(i => i.id === newItem.id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
            } else if (newItem.type === 'console' && newItem.id) {
              updatedConsoles = updatedConsoles.map(c => c.id === newItem.id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
            } else if (newItem.type === 'accessory' && newItem.id) {
              updatedGifts = updatedGifts.map(g => g.id === newItem.id ? { ...g, status: 'vendido', updated_at: nowIso } : g);
            }
          }

          setLocalData('iphones', updatedIphones);
          setLocalData('consoles', updatedConsoles);
          setLocalData('gifts', updatedGifts);
        }

        if (data.iphone_id && oldSale.iphone_id !== data.iphone_id) {
          const localIphones = getLocalData('iphones');
          let updatedIphones = [...localIphones];
          if (oldSale.iphone_id) {
            updatedIphones = updatedIphones.map(i => i.id === oldSale.iphone_id ? { ...i, status: 'disponivel', updated_at: nowIso } : i);
          }
          updatedIphones = updatedIphones.map(i => i.id === data.iphone_id ? { ...i, status: 'vendido', updated_at: nowIso } : i);
          setLocalData('iphones', updatedIphones);
        }
        if (data.console_id && oldSale.console_id !== data.console_id) {
          const localConsoles = getLocalData('consoles');
          let updatedConsoles = [...localConsoles];
          if (oldSale.console_id) {
            updatedConsoles = updatedConsoles.map(c => c.id === oldSale.console_id ? { ...c, status: 'disponivel', updated_at: nowIso } : c);
          }
          updatedConsoles = updatedConsoles.map(c => c.id === data.console_id ? { ...c, status: 'vendido', updated_at: nowIso } : c);
          setLocalData('consoles', updatedConsoles);
        }

        const existingLocalSale = localSales.find(item => item.id === id) || {};
        const mergedLocalSale = { ...existingLocalSale, ...data, id, updated_at: nowIso };
        setLocalData('sales', localSales.some(item => item.id === id)
          ? localSales.map(item => item.id === id ? mergedLocalSale : item)
          : [...localSales, mergedLocalSale]);
        notifyDataMutation('sales', 'update', mergedLocalSale);
        await Promise.race([
          cloudApi.upsertItem('sales', mergedLocalSale).catch(err => console.warn('[Cloud Update Sale] Warn:', err)),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      }
    },
    delete: async (id: string) => {
      recordLocalDelete('sales', id);
      cloudApi.deleteItem('sales', id).catch(err => console.warn('[Cloud Delete] Warn:', err));
      notifyDataMutation('sales', 'delete', { id });

      try {
        // Get sale to revert iPhone/Console status
        let getSaleQuery = supabase.from('sales').select('iphone_id, console_id').eq('id', id);
        const { data: sale } = await getSaleQuery.single();
        
        if (sale) {
          if (sale.iphone_id) {
            try {
              await supabase.from('iphones').update({ status: 'disponivel' }).eq('id', sale.iphone_id);
            } catch (e) {}
          }
          if (sale.console_id) {
            try {
              await supabase.from('consoles').update({ status: 'disponivel' }).eq('id', sale.console_id);
            } catch (e) {}
          }
        }
        
        try {
          const { error: delError } = await supabase.from('sales').delete().eq('id', id);
          if (!delError) {
            removeOfflineOperationsForRecord('sales', id);
          }
        } catch (e) {}

        // Keep local cache in sync
        const localSales = getLocalData('sales');
        const existingSale = sale || localSales.find(s => s.id === id);
        setLocalData('sales', localSales.filter(item => item.id !== id));

        if (existingSale?.iphone_id) {
          const localIphones = getLocalData('iphones');
          setLocalData('iphones', localIphones.map(i => i.id === existingSale.iphone_id ? { ...i, status: 'disponivel' } : i));
        }
        if (existingSale?.console_id) {
          const localConsoles = getLocalData('consoles');
          setLocalData('consoles', localConsoles.map(c => c.id === existingSale.console_id ? { ...c, status: 'disponivel' } : c));
        }
      } catch (err: any) {
        console.warn('Sales delete error (handled):', err);
        const localSales = getLocalData('sales');
        setLocalData('sales', localSales.filter(item => item.id !== id));
      }
    }
  },
  warranty_history: {
    list: async () => {
      try {
        let query = supabase.from('warranty_history').select('*');
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;
        tryCacheUserIdFromRows(data);
        
        const deletedIds = getLocalDeletedIds('warranty_history');
        const local = getLocalData('warranty_history');
        const merged = [...(data || []), ...local.filter((l: any) => !data?.some((d: any) => d.id === l.id))].filter((i: any) => !deletedIds.includes(i.id));
        setLocalData('warranty_history', merged);
        return merged;
      } catch (err: any) {
        notifyOffline(err);
        return getLocalData('warranty_history');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const insertData = { ...data, id, created_at: new Date().toISOString() };
      try {
        const userId = await getCurrentUserId();
        if (userId) insertData.user_id = userId;
        const { data: newItem, error } = await supabase.from('warranty_history').insert(insertData).select().single();
        if (error) throw error;
        const local = getLocalData('warranty_history');
        setLocalData('warranty_history', [...local, newItem]);
        cloudApi.upsertItem('warranty_history', newItem);
        notifyDataMutation('warranty_history', 'create', newItem);
        return newItem;
      } catch (err: any) {
        notifyOffline(err);
        const local = getLocalData('warranty_history');
        setLocalData('warranty_history', [...local, insertData]);
        cloudApi.upsertItem('warranty_history', insertData);
        notifyDataMutation('warranty_history', 'create', insertData);
        return insertData;
      }
    },
    update: async (id: string, data: any) => {
      try {
        const updateData = { ...data, updated_at: new Date().toISOString() };
        await supabase.from('warranty_history').update(updateData).eq('id', id);
        const local = getLocalData('warranty_history');
        setLocalData('warranty_history', local.map((item: any) => item.id === id ? { ...item, ...updateData } : item));
        cloudApi.updateItem('warranty_history', id, updateData);
        notifyDataMutation('warranty_history', 'update', { id, ...updateData });
      } catch (err: any) {
        notifyOffline(err);
        const local = getLocalData('warranty_history');
        setLocalData('warranty_history', local.map((item: any) => item.id === id ? { ...item, ...data } : item));
        cloudApi.updateItem('warranty_history', id, data);
        notifyDataMutation('warranty_history', 'update', { id, ...data });
      }
    },
    delete: async (id: string) => {
      recordLocalDelete('warranty_history', id);
      const local = getLocalData('warranty_history');
      setLocalData('warranty_history', local.filter((item: any) => item.id !== id));
      cloudApi.deleteItem('warranty_history', id);
      notifyDataMutation('warranty_history', 'delete', { id });
      try {
        await supabase.from('warranty_history').delete().eq('id', id);
      } catch (e) {}
    }
  },
  purchases: {
    list: async () => {
      try {
        let query = supabase.from('purchases').select('*');
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;
        setLocalData('purchases', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing purchases from Supabase, falling back to local:', err);
        return getLocalData('purchases');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { ...data, id, user_id: userId };
      try {
        const { error } = await supabase.from('purchases').insert([insertData]);
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback saving purchase locally:', err);
      }
      const local = getLocalData('purchases');
      setLocalData('purchases', [insertData, ...local]);
      return insertData;
    }
  },

  product_units: {
    list: async () => {
      try {
        let query = supabase.from('product_units').select('*');
        const { data, error } = await query;
        if (error) throw error;
        setLocalData('product_units', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing product_units from Supabase, falling back to local:', err);
        return getLocalData('product_units');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { ...data, id, user_id: userId };
      try {
        const { error } = await supabase.from('product_units').insert([insertData]);
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback saving product unit locally:', err);
      }
      const local = getLocalData('product_units');
      setLocalData('product_units', [insertData, ...local]);
      return insertData;
    },
    update: async (id: string, data: any) => {
      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('product_units').update(data).eq('id', id);
        if (userId) query = query;
        const { error } = await query;
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback updating product unit locally:', err);
      }
      const local = getLocalData('product_units');
      setLocalData('product_units', local.map(i => i.id === id ? { ...i, ...data } : i));
    }
  },
  fiscal_documents: {
    list: async () => {
      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('fiscal_documents').select('*');
        if (userId) query = query;
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;
        setLocalData('fiscal_documents', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing fiscal_documents from Supabase, falling back to local:', err);
        return getLocalData('fiscal_documents');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { ...data, id, user_id: userId };
      try {
        const { error } = await supabase.from('fiscal_documents').insert([insertData]);
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback saving fiscal doc locally:', err);
      }
      const local = getLocalData('fiscal_documents');
      setLocalData('fiscal_documents', [insertData, ...local]);
      return insertData;
    }
  },
  fiscal_configs: {
    get: async () => {
      try {
        let query = supabase.from('fiscal_configs').select('*');
        const { data, error } = await query.maybeSingle();
        if (error) throw error;
        if (data) setLocalData('fiscal_configs', [data]);
        return data;
      } catch (err: any) {
        console.warn('Error getting fiscal_configs from Supabase, falling back to local:', err);
        const local = getLocalData('fiscal_configs');
        return local[0] || null;
      }
    },
    update: async (data: any) => {
      const userId = await getCurrentUserId();
      const local = getLocalData('fiscal_configs');
      const existing = local[0];
      const updateData = { ...data, user_id: userId };
      
      try {
        if (existing) {
          let query = supabase.from('fiscal_configs').update(updateData).eq('id', existing.id);
          await query;
        } else {
          const id = generateId();
          await supabase.from('fiscal_configs').insert([{ ...updateData, id }]);
        }
      } catch (err: any) {
        console.warn('Fallback updating fiscal config locally:', err);
      }
      setLocalData('fiscal_configs', [updateData]);
    }
  },

  gifts: {
    list: async () => {
      try {
        let query = supabase.from('gifts').select('*');
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;
        setLocalData('gifts', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing gifts from Supabase, falling back to local:', err);
        return getLocalData('gifts');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { ...data, id, user_id: userId, created_at: new Date().toISOString() };
      try {
        const { error } = await supabase.from('gifts').insert([insertData]);
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback saving gift locally:', err);
      }
      const local = getLocalData('gifts');
      setLocalData('gifts', [insertData, ...local]);
      return insertData;
    },
    update: async (id: string, data: any) => {
      try {
        let query = supabase.from('gifts').update(data).eq('id', id);
        const { error } = await query;
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback updating gift locally:', err);
      }
      const local = getLocalData('gifts');
      setLocalData('gifts', local.map(i => i.id === id ? { ...i, ...data } : i));
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('gifts', id);
        await cloudApi.deleteItem('gifts', id);
      } catch (err: any) {
        console.warn('Fallback deleting gift locally:', err);
      }
      const local = getLocalData('gifts');
      setLocalData('gifts', local.filter(i => i.id !== id));
    }
  },
  gift_purchases: {
    list: async () => {
      try {
        let query = supabase.from('gift_purchases').select('*');
        const { data, error } = await query.order('purchase_date', { ascending: false });
        if (error) throw error;
        setLocalData('gift_purchases', data || []);
        return data || [];
      } catch (err: any) {
        if (err.code !== 'PGRST205') {
          console.warn('Error listing gift_purchases from Supabase, falling back to local:', err);
        }
        return getLocalData('gift_purchases');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { ...data, id, user_id: userId, created_at: new Date().toISOString() };
      try {
        const { error } = await supabase.from('gift_purchases').insert([insertData]);
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback saving gift purchase locally:', err);
      }
      const local = getLocalData('gift_purchases');
      setLocalData('gift_purchases', [insertData, ...local]);
      return insertData;
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('gift_purchases', id);
        await cloudApi.deleteItem('gift_purchases', id);
      } catch (err: any) {
        console.warn('Fallback deleting gift purchase locally:', err);
      }
      const local = getLocalData('gift_purchases');
      setLocalData('gift_purchases', local.filter(i => i.id !== id));
    }
  },
  gift_dispatches: {
    list: async () => {
      try {
        let query = supabase.from('gift_dispatches').select('*');
        const { data, error } = await query.order('dispatch_date', { ascending: false });
        if (error) throw error;
        setLocalData('gift_dispatches', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing gift_dispatches from Supabase, falling back to local:', err);
        return getLocalData('gift_dispatches');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { ...data, id, user_id: userId, created_at: new Date().toISOString() };
      try {
        const { error } = await supabase.from('gift_dispatches').insert([insertData]);
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback saving gift dispatch locally:', err);
      }
      const local = getLocalData('gift_dispatches');
      setLocalData('gift_dispatches', [insertData, ...local]);
      return insertData;
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('gift_dispatches', id);
        await cloudApi.deleteItem('gift_dispatches', id);
      } catch (err: any) {
        console.warn('Fallback deleting gift dispatch locally:', err);
      }
      const local = getLocalData('gift_dispatches');
      setLocalData('gift_dispatches', local.filter(i => i.id !== id));
    }
  },
  accessory_sales: {
    list: async () => {
      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('accessory_sales').select('*');
        if (userId) query = query;
        const { data, error } = await query.order('sale_date', { ascending: false });
        if (error) throw error;
        setLocalData('accessory_sales', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing accessory_sales from Supabase, falling back to local:', err);
        return getLocalData('accessory_sales');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { ...data, id, user_id: userId, created_at: new Date().toISOString() };
      try {
        const { error } = await supabase.from('accessory_sales').insert([insertData]);
        if (error) throw error;
      } catch (err: any) {
        console.warn('Fallback saving accessory sale locally:', err);
      }
      const local = getLocalData('accessory_sales');
      setLocalData('accessory_sales', [insertData, ...local]);
      return insertData;
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('accessory_sales', id);
        await cloudApi.deleteItem('accessory_sales', id);
      } catch (err: any) {
        console.warn('Fallback deleting accessory sale locally:', err);
      }
      const local = getLocalData('accessory_sales');
      setLocalData('accessory_sales', local.filter(i => i.id !== id));
    }
  },

  product_photos: {
    list: async (): Promise<ProductPhoto[]> => {
      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('product_photos').select('*');
        if (userId) query = query;
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;
        setLocalData('product_photos', data || []);
        return (data || []) as ProductPhoto[];
      } catch (err: any) {
        console.warn('Error listing product_photos from Supabase, falling back to local:', err);
        return getLocalData('product_photos') as ProductPhoto[];
      }
    },
    create: async (data: Omit<ProductPhoto, 'id'>): Promise<ProductPhoto> => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = {
        ...data,
        id,
        user_id: userId,
        created_at: data.created_at || new Date().toISOString()
      };
      try {
        await supabase.from('product_photos').insert([insertData]);
      } catch (err: any) {
        console.warn('Fallback saving product photo locally:', err);
      }
      const local = getLocalData('product_photos');
      const existingIdx = local.findIndex((item: any) => item.data_url === insertData.data_url);
      let updatedLocal: any[];
      if (existingIdx >= 0) {
        updatedLocal = [...local];
        updatedLocal[existingIdx] = insertData;
      } else {
        updatedLocal = [insertData, ...local];
      }
      setLocalData('product_photos', updatedLocal);
      cloudApi.upsertItem('product_photos', insertData).catch(err => console.warn('[Cloud Upsert Photo] Warn:', err));
      return insertData as ProductPhoto;
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('product_photos', id);
        await cloudApi.deleteItem('product_photos', id);
        const userId = await getCurrentUserId();
        if (userId) {
          await supabase.from('product_photos').delete().eq('id', id);
        }
      } catch (err: any) {
        console.warn('Fallback deleting product photo locally:', err);
      }
      const local = getLocalData('product_photos');
      setLocalData('product_photos', local.filter((i: any) => i.id !== id));
    }
  },

  notes: {
    list: async () => {
      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('notes').select('*');
        if (userId) query = query;
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) throw error;
        setLocalData('notes', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing notes from Supabase, falling back to local:', err);
        return getLocalData('notes');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { 
        ...data, 
        id, 
        user_id: userId, 
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      try {
        await supabase.from('notes').insert([insertData]);
      } catch (err: any) {
        console.warn('Fallback saving note locally:', err);
      }
      const local = getLocalData('notes');
      setLocalData('notes', [insertData, ...local]);
      return insertData;
    },
    update: async (id: string, data: any) => {
      const updateData = { ...data, updated_at: new Date().toISOString() };
      try {
        await supabase.from('notes').update(updateData).eq('id', id);
      } catch (err: any) {
        console.warn('Fallback updating note locally:', err);
      }
      const local = getLocalData('notes');
      setLocalData('notes', local.map(i => i.id === id ? { ...i, ...updateData } : i));
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('notes', id);
        await cloudApi.deleteItem('notes', id);
        const userId = await getCurrentUserId();
        if (userId) {
          await supabase.from('notes').delete().eq('id', id);
        }
      } catch (err: any) {
        console.warn('Fallback deleting note locally:', err);
      }
      const local = getLocalData('notes');
      setLocalData('notes', local.filter(i => i.id !== id));
    }
  },

  note_checklist_items: {
    list: async () => {
      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('note_checklist_items').select('*');
        if (userId) query = query;
        const { data, error } = await query.order('created_at', { ascending: true });
        if (error) throw error;
        setLocalData('note_checklist_items', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing note_checklist_items from Supabase, falling back to local:', err);
        return getLocalData('note_checklist_items');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { 
        ...data, 
        id, 
        user_id: userId,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      try {
        await supabase.from('note_checklist_items').insert([insertData]);
      } catch (err: any) {
        console.warn('Fallback saving note checklist item locally:', err);
      }
      const local = getLocalData('note_checklist_items');
      setLocalData('note_checklist_items', [...local, insertData]);
      return insertData;
    },
    update: async (id: string, data: any) => {
      const updateData = { ...data, updated_at: new Date().toISOString() };
      try {
        await supabase.from('note_checklist_items').update(updateData).eq('id', id);
      } catch (err: any) {
        console.warn('Fallback updating note checklist item locally:', err);
      }
      const local = getLocalData('note_checklist_items');
      setLocalData('note_checklist_items', local.map(i => i.id === id ? { ...i, ...updateData } : i));
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('note_checklist_items', id);
        await cloudApi.deleteItem('note_checklist_items', id);
        const userId = await getCurrentUserId();
        if (userId) {
          await supabase.from('note_checklist_items').delete().eq('id', id);
        }
      } catch (err: any) {
        console.warn('Fallback deleting note checklist item locally:', err);
      }
      const local = getLocalData('note_checklist_items');
      setLocalData('note_checklist_items', local.filter(i => i.id !== id));
    }
  },

  note_audio: {
    list: async () => {
      try {
        const userId = await getCurrentUserId();
        let query = supabase.from('note_audio').select('*');
        if (userId) query = query;
        const { data, error } = await query.order('created_at', { ascending: true });
        if (error) throw error;
        setLocalData('note_audio', data || []);
        return data || [];
      } catch (err: any) {
        console.warn('Error listing note_audio from Supabase, falling back to local:', err);
        return getLocalData('note_audio');
      }
    },
    create: async (data: any) => {
      const id = generateId();
      const userId = await getCurrentUserId();
      const insertData = { 
        ...data, 
        id, 
        user_id: userId,
        created_at: new Date().toISOString()
      };
      try {
        await supabase.from('note_audio').insert([insertData]);
      } catch (err: any) {
        console.warn('Fallback saving note audio locally:', err);
      }
      const local = getLocalData('note_audio');
      setLocalData('note_audio', [...local, insertData]);
      return insertData;
    },
    delete: async (id: string) => {
      try {
        recordLocalDelete('note_audio', id);
        await cloudApi.deleteItem('note_audio', id);
        const userId = await getCurrentUserId();
        if (userId) {
          await supabase.from('note_audio').delete().eq('id', id);
        }
      } catch (err: any) {
        console.warn('Fallback deleting note audio locally:', err);
      }
      const local = getLocalData('note_audio');
      setLocalData('note_audio', local.filter(i => i.id !== id));
    }
  },

  collection_history: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('collection_history:list', async () => {
      const local = getLocalData('collection_history');
      try {
        const remote = await cloudApi.fetchTable('collection_history');
        if (Array.isArray(remote) && remote.length > 0) {
          const map = new Map<string, any>();
          for (const item of local) {
            if (item?.id) map.set(item.id, item);
          }
          for (const item of remote) {
            if (!item?.id) continue;
            const ex = map.get(item.id);
            const exTime = new Date(ex?.updated_at || ex?.created_at || 0).getTime();
            const inTime = new Date(item.updated_at || item.created_at || 0).getTime();
            if (!ex || inTime >= exTime) {
              map.set(item.id, { ...(ex || {}), ...item });
            }
          }
          const merged = Array.from(map.values()).sort(
            (a: any, b: any) =>
              new Date(b.initiated_at || b.created_at || 0).getTime() -
              new Date(a.initiated_at || a.created_at || 0).getTime()
          );
          setLocalData('collection_history', merged, true);
          return merged;
        }
      } catch {
        // Offline / local fallback
      }
      return [...local].sort(
        (a: any, b: any) =>
          new Date(b.initiated_at || b.created_at || 0).getTime() -
          new Date(a.initiated_at || a.created_at || 0).getTime()
      );
      }, { ttlMs: 4000, bypassCache: options?.bypassCache });
    },
    create: async (data: any) => {
      const id = data?.id || generateId();
      const now = new Date().toISOString();
      const userId = await getCurrentUserId().catch(() => null);
      const record = {
        ...data,
        id,
        user_id: data?.user_id || userId || '',
        initiated_at: data?.initiated_at || now,
        created_at: data?.created_at || now,
        updated_at: now
      };
      const local = getLocalData('collection_history');
      setLocalData('collection_history', [record, ...local.filter((i: any) => i?.id !== id)]);
      notifyDataMutation('collection_history', 'create', record);
      await Promise.race([
        cloudApi.upsertItem('collection_history', record).catch(() => false),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
      return record;
    },
    update: async (id: string, data: any) => {
      const now = new Date().toISOString();
      const local = getLocalData('collection_history');
      const existing = local.find((i: any) => i?.id === id) || {};
      const updated = {
        ...existing,
        ...data,
        id,
        updated_at: now
      };
      setLocalData(
        'collection_history',
        local.map((i: any) => (i?.id === id ? updated : i))
      );
      notifyDataMutation('collection_history', 'update', updated);
      await Promise.race([
        cloudApi.upsertItem('collection_history', updated).catch(() => false),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
      return updated;
    }
  },

  collection_snapshots: {
    list: async (options?: { bypassCache?: boolean }) => {
      return runCoalescedRead('collection_snapshots:list', async () => {
      const local = getLocalData('collection_snapshots');
      try {
        const remote = await cloudApi.fetchTable('collection_snapshots');
        if (Array.isArray(remote) && remote.length > 0) {
          const map = new Map<string, any>();
          for (const item of local) {
            if (item?.id) map.set(item.id, item);
          }
          for (const item of remote) {
            if (!item?.id) continue;
            const ex = map.get(item.id);
            const exTime = new Date(ex?.updated_at || ex?.created_at || 0).getTime();
            const inTime = new Date(item.updated_at || item.created_at || 0).getTime();
            if (!ex || inTime >= exTime) {
              map.set(item.id, { ...(ex || {}), ...item });
            }
          }
          const merged = Array.from(map.values());
          setLocalData('collection_snapshots', merged, true);
          return merged;
        }
      } catch {
        // Offline / local fallback
      }
      return local;
      }, { ttlMs: 4000, bypassCache: options?.bypassCache });
    },
    upsert: async (data: any) => {
      const now = new Date().toISOString();
      const id = data?.id || `${data.sale_id}_inst_${data.installment_index}`;
      const local = getLocalData('collection_snapshots');
      const existing = local.find((i: any) => i?.id === id);
      const userId = await getCurrentUserId().catch(() => null);
      const record = {
        ...(existing || {}),
        ...data,
        id,
        user_id: data?.user_id || existing?.user_id || userId || '',
        created_at: existing?.created_at || data?.created_at || now,
        updated_at: now
      };
      const nextList = existing
        ? local.map((i: any) => (i?.id === id ? record : i))
        : [...local, record];
      setLocalData('collection_snapshots', nextList);
      notifyDataMutation('collection_snapshots', existing ? 'update' : 'create', record);
      await Promise.race([
        cloudApi.upsertItem('collection_snapshots', record).catch(() => false),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
      return record;
    }
  },

  deduplicateDatabase: async (): Promise<{ success: boolean; message: string; stats: Record<string, number> }> => {
    const stats: Record<string, number> = {
      clients: 0,
      iphones: 0,
      consoles: 0,
      suppliers: 0,
      sales: 0,
      prices: 0
    };

    try {
      const userId = await getCurrentUserId().catch(() => null);

      // 1. DEDUPLICATE CLIENTS
      const clients = (getLocalData('clients') || []) as Client[];
      const uniqueClients: Client[] = [];
      const clientIdMap: Record<string, string> = {}; // duplicateId -> canonicalId
      const deletedClientIds: string[] = [];

      for (const c of clients) {
        if (!c || !c.id) continue;
        const cleanCpf = c.cpf ? c.cpf.replace(/\D/g, '') : '';
        const cleanPhone = c.phone ? c.phone.replace(/\D/g, '') : '';
        const normName = (c.name || '').trim().toLowerCase();

        const existingIndex = uniqueClients.findIndex(ex => {
          if (ex.id === c.id) return true;
          const exCpf = ex.cpf ? ex.cpf.replace(/\D/g, '') : '';
          const exPhone = ex.phone ? ex.phone.replace(/\D/g, '') : '';
          const exName = (ex.name || '').trim().toLowerCase();

          if (cleanCpf && exCpf && cleanCpf.length >= 11 && cleanCpf === exCpf) return true;
          if (cleanPhone && exPhone && cleanPhone.length >= 8 && cleanPhone === exPhone) return true;
          if (normName && exName && normName === exName) return true;
          return false;
        });

        if (existingIndex >= 0) {
          const canonical = uniqueClients[existingIndex];
          clientIdMap[c.id] = canonical.id;
          if (c.id !== canonical.id) {
            deletedClientIds.push(c.id);
            stats.clients++;
          }
          // Merge best available info into canonical
          uniqueClients[existingIndex] = {
            ...c,
            ...canonical,
            phone: canonical.phone || c.phone || '',
            cpf: canonical.cpf || c.cpf,
            email: canonical.email || c.email,
            address: canonical.address || c.address,
            street: canonical.street || c.street,
            number: canonical.number || c.number,
            city: canonical.city || c.city,
            state: canonical.state || c.state,
            neighborhood: canonical.neighborhood || c.neighborhood,
          };
        } else {
          uniqueClients.push(c);
          clientIdMap[c.id] = c.id;
        }
      }

      if (stats.clients > 0 || deletedClientIds.length > 0) {
        setLocalData('clients', uniqueClients);
        for (const id of deletedClientIds) {
          recordLocalDelete('clients', id);
          if (userId) {
            try { await supabase.from('clients').delete().eq('id', id); } catch (e) {}
          }
        }
      }

      // 2. DEDUPLICATE SUPPLIERS
      const suppliers = (getLocalData('suppliers') || []) as Supplier[];
      const uniqueSuppliers: Supplier[] = [];
      const supplierIdMap: Record<string, string> = {};
      const deletedSupplierIds: string[] = [];

      for (const s of suppliers) {
        if (!s || !s.id) continue;
        const normName = (s.name || '').trim().toLowerCase();
        const existingIndex = uniqueSuppliers.findIndex(ex => ex.id === s.id || (ex.name || '').trim().toLowerCase() === normName);

        if (existingIndex >= 0) {
          const canonical = uniqueSuppliers[existingIndex];
          supplierIdMap[s.id] = canonical.id;
          if (s.id !== canonical.id) {
            deletedSupplierIds.push(s.id);
            stats.suppliers++;
          }
          uniqueSuppliers[existingIndex] = {
            ...s,
            ...canonical,
            contact: canonical.contact || s.contact || ''
          };
        } else {
          uniqueSuppliers.push(s);
          supplierIdMap[s.id] = s.id;
        }
      }

      if (stats.suppliers > 0 || deletedSupplierIds.length > 0) {
        setLocalData('suppliers', uniqueSuppliers);
        for (const id of deletedSupplierIds) {
          recordLocalDelete('suppliers', id);
          if (userId) {
            try { await supabase.from('suppliers').delete().eq('id', id); } catch (e) {}
          }
        }
      }

      // 3. DEDUPLICATE IPHONES
      const iphones = (getLocalData('iphones') || []) as iPhone[];
      const uniqueIphones: iPhone[] = [];
      const iphoneIdMap: Record<string, string> = {};
      const deletedIphoneIds: string[] = [];

      for (const phone of iphones) {
        if (!phone || !phone.id) continue;
        const cleanImei = phone.imei ? phone.imei.trim().toUpperCase() : '';
        const normModel = (phone.model || '').trim().toLowerCase();
        const normStorage = (phone.storage || '').trim().toLowerCase();
        const normColor = (phone.color || '').trim().toLowerCase();

        const existingIndex = uniqueIphones.findIndex(ex => {
          if (ex.id === phone.id) return true;
          const exImei = ex.imei ? ex.imei.trim().toUpperCase() : '';
          if (cleanImei && exImei && cleanImei.length >= 6 && cleanImei === exImei) return true;
          const sameModel = normModel === (ex.model || '').trim().toLowerCase();
          const sameStorage = normStorage === (ex.storage || '').trim().toLowerCase();
          const sameColor = normColor === (ex.color || '').trim().toLowerCase();
          const samePrice = Math.abs(Number(phone.buy_price || 0) - Number(ex.buy_price || 0)) < 0.01;
          const phoneDate = new Date(phone.buy_date || 0).getTime();
          const exDate = new Date(ex.buy_date || 0).getTime();
          const sameDate = Math.abs(phoneDate - exDate) < 60000;
          return sameModel && sameStorage && sameColor && samePrice && sameDate;
        });

        if (existingIndex >= 0) {
          const canonical = uniqueIphones[existingIndex];
          iphoneIdMap[phone.id] = canonical.id;
          if (phone.id !== canonical.id) {
            deletedIphoneIds.push(phone.id);
            stats.iphones++;
          }
          const finalStatus = (canonical.status === 'vendido' || phone.status === 'vendido') ? 'vendido' : (canonical.status || phone.status);
          uniqueIphones[existingIndex] = {
            ...phone,
            ...canonical,
            status: finalStatus,
            imei: canonical.imei || phone.imei,
            supplier_id: canonical.supplier_id || phone.supplier_id || (phone.supplier_id ? supplierIdMap[phone.supplier_id] : '')
          };
        } else {
          const mapped = {
            ...phone,
            supplier_id: phone.supplier_id ? (supplierIdMap[phone.supplier_id] || phone.supplier_id) : phone.supplier_id
          };
          uniqueIphones.push(mapped);
          iphoneIdMap[phone.id] = phone.id;
        }
      }

      if (stats.iphones > 0 || deletedIphoneIds.length > 0) {
        setLocalData('iphones', uniqueIphones);
        for (const id of deletedIphoneIds) {
          recordLocalDelete('iphones', id);
          if (userId) {
            try { await supabase.from('iphones').delete().eq('id', id); } catch (e) {}
          }
        }
      }

      // 4. DEDUPLICATE CONSOLES
      const consoles = (getLocalData('consoles') || []) as Console[];
      const uniqueConsoles: Console[] = [];
      const consoleIdMap: Record<string, string> = {};
      const deletedConsoleIds: string[] = [];

      for (const c of consoles) {
        if (!c || !c.id) continue;
        const normModel = (c.model || '').trim().toLowerCase();
        const normVersion = (c.version || '').trim().toLowerCase();

        const existingIndex = uniqueConsoles.findIndex(ex => {
          if (ex.id === c.id) return true;
          const sameModel = normModel === (ex.model || '').trim().toLowerCase();
          const sameVersion = normVersion === (ex.version || '').trim().toLowerCase();
          const samePrice = Math.abs(Number(c.buy_price || 0) - Number(ex.buy_price || 0)) < 0.01;
          const cDate = new Date(c.buy_date || 0).getTime();
          const exDate = new Date(ex.buy_date || 0).getTime();
          const sameDate = Math.abs(cDate - exDate) < 60000;
          return sameModel && sameVersion && samePrice && sameDate;
        });

        if (existingIndex >= 0) {
          const canonical = uniqueConsoles[existingIndex];
          consoleIdMap[c.id] = canonical.id;
          if (c.id !== canonical.id) {
            deletedConsoleIds.push(c.id);
            stats.consoles++;
          }
          const finalStatus = (canonical.status === 'vendido' || c.status === 'vendido') ? 'vendido' : (canonical.status || c.status);
          uniqueConsoles[existingIndex] = {
            ...c,
            ...canonical,
            status: finalStatus
          };
        } else {
          uniqueConsoles.push(c);
          consoleIdMap[c.id] = c.id;
        }
      }

      if (stats.consoles > 0 || deletedConsoleIds.length > 0) {
        setLocalData('consoles', uniqueConsoles);
        for (const id of deletedConsoleIds) {
          recordLocalDelete('consoles', id);
          if (userId) {
            try { await supabase.from('consoles').delete().eq('id', id); } catch (e) {}
          }
        }
      }

      // 5. DEDUPLICATE SALES
      const sales = (getLocalData('sales') || []) as Sale[];
      const uniqueSales: Sale[] = [];
      const deletedSaleIds: string[] = [];

      for (const s of sales) {
        if (!s || !s.id) continue;
        const mappedClientId = s.client_id ? (clientIdMap[s.client_id] || s.client_id) : s.client_id;
        const mappedIphoneId = s.iphone_id ? (iphoneIdMap[s.iphone_id] || s.iphone_id) : s.iphone_id;
        const mappedConsoleId = s.console_id ? (consoleIdMap[s.console_id] || s.console_id) : s.console_id;
        const sDate = s.sale_date ? new Date(s.sale_date).getTime() : 0;

        const existingIndex = uniqueSales.findIndex(ex => {
          return ex.id === s.id;
        });

        if (existingIndex >= 0) {
          const canonical = uniqueSales[existingIndex];
          if (s.id !== canonical.id) {
            deletedSaleIds.push(s.id);
            stats.sales++;
          }
          
          const highestPaid = Math.max(Number(canonical.installments_paid) || 0, Number(s.installments_paid) || 0);
          const signatureData = canonical.signature_data || s.signature_data;
          const signedAt = canonical.signed_at || s.signed_at;
          const signedIp = canonical.signed_ip || s.signed_ip;
          
          let mergedCustom = canonical.custom_payments || s.custom_payments;
          try {
            const c1 = typeof canonical.custom_payments === 'string' ? JSON.parse(canonical.custom_payments) : (canonical.custom_payments || {});
            const c2 = typeof s.custom_payments === 'string' ? JSON.parse(s.custom_payments) : (s.custom_payments || {});
            const mergedObj = { ...c2, ...c1 };
            mergedCustom = JSON.stringify(mergedObj);
            localStorage.setItem(`inst_payments_${canonical.id}`, mergedCustom);
          } catch (e) {}

          uniqueSales[existingIndex] = {
            ...s,
            ...canonical,
            client_id: mappedClientId,
            iphone_id: mappedIphoneId,
            console_id: mappedConsoleId,
            installments_paid: highestPaid,
            signature_data: signatureData,
            signed_at: signedAt,
            signed_ip: signedIp,
            custom_payments: mergedCustom
          };
        } else {
          uniqueSales.push({
            ...s,
            client_id: mappedClientId,
            iphone_id: mappedIphoneId,
            console_id: mappedConsoleId
          });
        }
      }

      if (stats.sales > 0 || deletedSaleIds.length > 0) {
        setLocalData('sales', uniqueSales);
        for (const id of deletedSaleIds) {
          recordLocalDelete('sales', id);
          if (userId) {
            try { await supabase.from('sales').delete().eq('id', id); } catch (e) {}
          }
        }
      }

      // 6. DEDUPLICATE PRICES
      const prices = (getLocalData('prices') || []) as PriceTableItem[];
      const uniquePrices: PriceTableItem[] = [];
      const deletedPriceIds: string[] = [];

      for (const p of prices) {
        if (!p || !p.id) continue;
        const key = `${p.category || ''}_${p.model || ''}_${p.version || ''}_${p.storage || ''}_${p.color || ''}_${p.condition || ''}`.toLowerCase();
        const existingIndex = uniquePrices.findIndex(ex => {
          if (ex.id === p.id) return true;
          const exKey = `${ex.category || ''}_${ex.model || ''}_${ex.version || ''}_${ex.storage || ''}_${ex.color || ''}_${ex.condition || ''}`.toLowerCase();
          return key === exKey;
        });

        if (existingIndex >= 0) {
          if (p.id !== uniquePrices[existingIndex].id) {
            deletedPriceIds.push(p.id);
            stats.prices++;
          }
        } else {
          uniquePrices.push(p);
        }
      }

      if (stats.prices > 0 || deletedPriceIds.length > 0) {
        setLocalData('prices', uniquePrices);
        for (const id of deletedPriceIds) {
          recordLocalDelete('prices', id);
          if (userId) {
            try { await supabase.from('prices').delete().eq('id', id); } catch (e) {}
          }
        }
      }

      return {
        success: true,
        message: `Limpeza e unificação concluídas! Registros duplicados foram consolidados com sucesso.`,
        stats
      };
    } catch (e: any) {
      console.error('Error during deduplication:', e);
      return {
        success: false,
        message: 'Erro durante unificação de cadastros: ' + e.message,
        stats
      };
    }
  },

  autoSeed: async () => {
    if (seedingPromise && isSeeding) return seedingPromise;
    
    isSeeding = true;
    seedingPromise = (async () => {
      try {
        const userId = await getCurrentUserId();
        if (!userId) {
          console.warn('Seeding skipped: No authenticated user session found.');
          return;
        }

        // Check if we already seeded these core clients to avoid duplicates
        let existingClients: any[] = [];
        try {
          const { data: remoteClients, error: checkErr } = await supabase
            .from('clients')
            .select('name')
            ;
          if (!checkErr && remoteClients) {
            existingClients = remoteClients;
          }
        } catch (checkErr) {
          console.warn('Could not query supabase clients for seed check, checking local data:', checkErr);
        }

        if (!existingClients.length) {
          existingClients = getLocalData('clients') || [];
        }
        
        const existingNames = (existingClients || []).map((c: any) => c.name || '');
        const coreNames = [
          'Ramon Dornelas Borges Henrique',
          'Yuri dos Santos Gonçalves',
          'Carlos Eduardo Reis Coelho'
        ];

        // Only seed if at least one core client is missing
        if (coreNames.every(name => existingNames.some(n => n.toLowerCase().includes(name.toLowerCase())))) {
          console.log('Core clients already exist. Skipping seed.');
          return;
        }

        await db.restoreFromWarranties();
      } catch (e) {
        console.error('Failed to auto seed:', e);
      } finally {
        isSeeding = false;
        seedingPromise = null;
      }
    })();
    
    return seedingPromise;
  },

  restoreFromWarranties: async (force = false) => {
    try {
      const userId = await getCurrentUserId();
      console.log('Restoring data from warranty notes. User ID:', userId, 'Force:', force);

      // Reset seeding flags if stuck or force requested
      isSeeding = false;
      seedingPromise = null;

      // 1. Check/create supplier
      const suppliersList = await db.suppliers.list();
      let supplierId = suppliersList[0]?.id;
      if (!supplierId) {
        try {
          const newSupplier = await db.suppliers.create({
            name: 'Fornecedor Principal',
            contact: 'Suporte Interno'
          });
          supplierId = newSupplier.id;
        } catch (supErr) {
          console.warn('Could not create supplier, using fallback ID', supErr);
          supplierId = 'default-supplier';
        }
      }

      // Check existing clients
      let existingNames: string[] = [];
      if (!force) {
        try {
          const { data: existingClients } = await supabase
            .from('clients')
            .select('name')
            ;
          existingNames = (existingClients || []).map(c => c.name);
        } catch (checkErr) {
          console.warn('Error checking existing clients, assuming empty list', checkErr);
        }
      }

      // --- CASE 1: Ramon Dornelas Borges Henrique ---
      if (!existingNames.includes('Ramon Dornelas Borges Henrique')) {
        const ramonClient = await db.clients.create({
          name: 'Ramon Dornelas Borges Henrique',
          phone: '(32) 99973-4568',
          cpf: '121.827.496-40',
          email: 'ramondornelas7@gmail.com',
          address: 'Dr José Inácio Garcia de Freitas, 51 - Eldorado (Casa)',
          city: 'Carangola',
          state: 'MG'
        });
        const ramonConsole = await db.consoles.create({
          model: 'PlayStation 4 slim 1T',
          version: 'Ps4 Slim',
          buy_price: 1300,
          buy_date: new Date('2026-06-20').toISOString(),
          status: 'vendido',
          condition: 'seminovo'
        });
        await db.sales.create({
          console_id: ramonConsole.id,
          client_id: ramonClient.id,
          sell_price: 1950,
          down_payment: 665,
          payment_method: 'Pix',
          sale_date: new Date('2026-06-27').toISOString(),
          installments: 3,
          installment_frequency: 'Mensal'
        });
      }

      // --- CASE 2: Yuri dos Santos Gonçalves ---
      if (!existingNames.some(n => n.toLowerCase().includes('yuri dos santos gonçalves'))) {
        const yuriClient = await db.clients.create({
          name: 'Yuri dos Santos Gonçalves',
          phone: '32 998099483',
          cpf: '18646790690',
          email: 'streetblazer2007@gmail.com',
          address: 'Contorno vista linda, 9 - Independência',
          city: 'Alto Caparaó',
          state: 'MG'
        });
        const yuriIphone = await db.iphones.create({
          model: 'iPhone 12',
          storage: '64GB',
          color: 'Vermelho purpura',
          buy_price: 1400,
          buy_date: new Date('2026-06-01').toISOString(),
          status: 'vendido',
          condition: 'seminovo',
          imei: 'MGJ73BR/A',
          supplier_id: supplierId
        });
        await db.sales.create({
          iphone_id: yuriIphone.id,
          client_id: yuriClient.id,
          sell_price: 2000,
          down_payment: 500,
          payment_method: 'Pix',
          sale_date: new Date('2026-06-06').toISOString(),
          installments: 6,
          installment_frequency: 'Semanal'
        });
      }

      // --- CASE 3: Carlos Eduardo Reis Coelho ---
      if (!existingNames.includes('Carlos Eduardo Reis Coelho')) {
        const carlosClient = await db.clients.create({
          name: 'Carlos Eduardo Reis Coelho',
          phone: '32 998147409',
          cpf: '157.203.006-27',
          email: 'carloseduardodosreis@gmail.com',
          address: 'Professor Funchal Garcia, 333 - Chevrang (casa)',
          city: 'Carangola',
          state: 'MG'
        });
        const carlosConsole = await db.consoles.create({
          model: 'PlayStation',
          version: 'PS5',
          buy_price: 3200,
          buy_date: new Date('2026-03-30').toISOString(),
          status: 'vendido',
          condition: 'lacrado'
        });
        await db.sales.create({
          console_id: carlosConsole.id,
          client_id: carlosClient.id,
          sell_price: 4000,
          down_payment: 0,
          payment_method: 'Pix',
          sale_date: new Date('2026-04-06').toISOString(),
          installments: 6,
          installment_frequency: 'Mensal'
        });
      }

      return { success: true, message: 'Dados restaurados com sucesso!' };
    } catch (e: any) {
      console.error('Restore error:', e);
      return { success: false, message: e.message || 'Erro ao restaurar dados' };
    }
  },

  restoreFromLocalStorage: async () => {
    try {
      const userId = await getCurrentUserId();
      const tables = ['clients', 'suppliers', 'iphones', 'consoles', 'sales', 'prices'];
      let restoredCount = 0;

      for (const table of tables) {
        const localData = getLocalData(table);
        if (localData && localData.length > 0) {
          console.log(`Found ${localData.length} items in local storage for ${table}`);
          // Try to sync them to Supabase
          for (const item of localData) {
            try {
              // Check if item already exists in Supabase (simple name check for clients)
              if (table === 'clients') {
                const { data: existing } = await supabase
                  .from('clients')
                  .select('id')
                  .eq('name', item.name)
                  
                  .maybeSingle();
                if (existing) continue;
              }
              
              const { id, created_at, user_id, ...cleanItem } = item;
              await (db as any)[table].create(cleanItem);
              restoredCount++;
            } catch (err) {
              console.warn(`Could not sync item from ${table}`, err);
            }
          }
        }
      }

      return { 
        success: true, 
        message: restoredCount > 0 
          ? `${restoredCount} registros recuperados do armazenamento local!` 
          : 'Nenhum dado novo encontrado no armazenamento local.' 
      };
    } catch (e: any) {
      console.error('Local storage restore error:', e);
      return { success: false, message: 'Erro ao buscar no armazenamento: ' + e.message };
    }
  },

  processWarrantyText: async (text: string) => {
    try {
      const response = await fetch(getCloudApiUrl('/api/process-warranty'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ textData: text })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Falha ao processar texto');
      }

      const data = await response.json();
      return await db.saveProcessedData(data);
    } catch (e: any) {
      console.error('Text processing error:', e);
      return { success: false, message: 'Erro ao processar texto: ' + e.message };
    }
  },

  processWarrantyFile: async (file: File) => {
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = reader.result as string;
          resolve(result.split(',')[1]);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const response = await fetch(getCloudApiUrl('/api/process-warranty'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileData: base64Data,
          mimeType: file.type
        })
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Falha ao processar arquivo');
      }

      const data = await response.json();
      return await db.saveProcessedData(data);
    } catch (e: any) {
      console.error('File processing error:', e);
      return { success: false, message: 'Erro ao processar arquivo: ' + e.message };
    }
  },

  saveProcessedData: async (data: any) => {
    try {
      const userId = await getCurrentUserId();
      
      // 1. Find or create Client
      let clientId = null;
      if (data.client_name) {
        // Try to find existing client first for THIS user
        let clientQuery = supabase
          .from('clients')
          .select('id')
          .ilike('name', `%${data.client_name}%`);
        
        if (userId) {
          clientQuery = clientQuery;
        }

        const { data: existingClients } = await clientQuery.limit(1);

        if (existingClients && existingClients.length > 0) {
          clientId = existingClients[0].id;
        } else {
          // Create new client
          const clientRes = await db.clients.create({
            name: data.client_name,
            phone: data.client_phone || '',
            cpf: data.client_cpf || '',
            email: data.client_email || '',
            address: data.client_address || '',
            city: data.client_city || '',
            state: data.client_state || ''
          });
          clientId = clientRes?.id;
        }
      }

      // 2. Find or create Product (iPhone or Console)
      if (data.product_model) {
        const isConsole = /ps|playstation|xbox|nintendo|switch/i.test(data.product_model);
        
        let productId = null;
        if (isConsole) {
          // Try to find existing available console for THIS user
          let consoleQuery = supabase
            .from('consoles')
            .select('id')
            .ilike('model', `%${data.product_model}%`)
            .eq('status', 'disponivel');
          
          if (userId) {
            consoleQuery = consoleQuery;
          }

          const { data: existingConsoles } = await consoleQuery.limit(1);

          if (existingConsoles && existingConsoles.length > 0) {
            productId = existingConsoles[0].id;
          } else {
            const consoleRes = await db.consoles.create({
              model: data.product_model,
              version: data.product_detail || '',
              buy_price: data.buy_price || 0,
              buy_date: data.sale_date || new Date().toISOString(),
              status: 'vendido',
              condition: 'seminovo'
            });
            productId = consoleRes?.id;
          }
        } else {
          // Try to find existing available iphone for THIS user
          let iphoneQuery = supabase
            .from('iphones')
            .select('id')
            .ilike('model', `%${data.product_model}%`)
            .eq('status', 'disponivel');
          
          if (userId) {
            iphoneQuery = iphoneQuery;
          }

          const { data: existingIphones } = await iphoneQuery.limit(1);

          if (existingIphones && existingIphones.length > 0) {
            productId = existingIphones[0].id;
          } else {
            const iphoneRes = await db.iphones.create({
              model: data.product_model,
              storage: data.product_detail || '',
              color: 'Preto',
              buy_price: data.buy_price || 0,
              supplier_id: '',
              buy_date: data.sale_date || new Date().toISOString(),
              status: 'vendido',
              condition: 'seminovo'
            });
            productId = iphoneRes?.id;
          }
        }

        // 3. Create Sale
        if (productId) {
          await db.sales.create({
            client_id: clientId || '',
            [isConsole ? 'console_id' : 'iphone_id']: productId,
            sell_price: data.sell_price || 0,
            payment_method: data.payment_method || 'Outro',
            installments: data.installments || 1,
            sale_date: data.sale_date || new Date().toISOString()
          });
        }
      }

      return { success: true, message: 'Dados processados e salvos com sucesso!', data };
    } catch (e: any) {
      console.error('Save error detailed:', e);
      return { success: false, message: 'Erro ao salvar dados extraídos: ' + (e.message || 'Erro desconhecido') };
    }
  }
};
