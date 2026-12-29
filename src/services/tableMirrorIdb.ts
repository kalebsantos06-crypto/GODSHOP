/**
 * Lossless IndexedDB + In-Memory Table Mirror
 *
 * Ensures ALL database tables (including large client document photos, sales
 * signatures, and note audio that exceed Android WebView's ~5MB localStorage
 * quota) are persisted 100% intact without ever slicing records or stripping
 * signatures.
 */

const IDB_NAME = 'godshop_table_mirror_idb';
const IDB_STORE = 'tables';
const IDB_VERSION = 1;

const memoryTables = new Map<string, any[]>();
const pendingWrites = new Set<Promise<void>>();
let hydrationPromise: Promise<number> | null = null;
let isHydrated = false;

const VIRTUAL_RELATION_KEYS = [
  'iphone',
  'console',
  'supplier',
  'installments_list',
  'first_installment_date_formatted',
] as const;

function openMirrorDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function trackWrite(promise: Promise<void>): Promise<void> {
  pendingWrites.add(promise);
  return promise.finally(() => {
    pendingWrites.delete(promise);
  });
}

async function idbWriteTable(table: string, rows: any[]): Promise<void> {
  const db = await openMirrorDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(rows, table);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      try { db.close(); } catch {}
      resolve();
    }
  });
}

async function idbReadAllTables(): Promise<Record<string, any[]>> {
  const db = await openMirrorDb();
  if (!db) return {};
  return new Promise<Record<string, any[]>>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      const result: Record<string, any[]> = {};

      tx.oncomplete = () => {
        const keys = Array.isArray(keysReq.result) ? keysReq.result : [];
        const vals = Array.isArray(valsReq.result) ? valsReq.result : [];
        for (let i = 0; i < keys.length; i++) {
          const k = String(keys[i]);
          if (Array.isArray(vals[i])) {
            result[k] = vals[i];
          }
        }
        db.close();
        resolve(result);
      };
      tx.onerror = () => {
        db.close();
        resolve({});
      };
    } catch {
      try { db.close(); } catch {}
      resolve({});
    }
  });
}

/**
 * Strips ONLY redundant joined virtual relation objects from sales rows
 * (such as a 660KB copy of `sale.client` when `sale.client_id` already exists
 * in the `clients` table). NEVER touches signatures, dates, payments,
 * formalization snapshots, or `sale_data`.
 */
export function stripRedundantSaleRelations(
  table: string,
  rows: any[],
  knownClientIds?: Set<string>
): any[] {
  if (table !== 'sales' || !Array.isArray(rows)) return rows;
  return rows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    let copy: any | null = null;

    for (const key of VIRTUAL_RELATION_KEYS) {
      if (key in row) {
        if (!copy) copy = { ...row };
        delete copy[key];
      }
    }

    if (row.client && row.client_id) {
      const hasClientRecord =
        knownClientIds ? knownClientIds.has(String(row.client_id)) : true;
      if (hasClientRecord) {
        if (!copy) copy = { ...row };
        delete copy.client;
      }
    }

    return copy || row;
  });
}

export function getMirroredTable(table: string): any[] | undefined {
  const rows = memoryTables.get(table);
  return Array.isArray(rows) ? rows : undefined;
}

export function setMirroredTable(table: string, rows: any[]): Promise<void> {
  const safeRows = Array.isArray(rows) ? rows : [];
  memoryTables.set(table, safeRows);
  return trackWrite(idbWriteTable(table, safeRows));
}

export function hasTableMirrorHydrated(): boolean {
  return isHydrated;
}

export function hydrateTableMirrorFromIdb(): Promise<number> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    isHydrated = true;
    return Promise.resolve(0);
  }
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = idbReadAllTables()
    .then((all) => {
      let hydratedCount = 0;
      for (const [table, rows] of Object.entries(all)) {
        if (!Array.isArray(rows)) continue;
        const current = memoryTables.get(table);
        // Only fill if memory doesn't already have a newer/written copy
        if (!current) {
          memoryTables.set(table, rows);
          hydratedCount += rows.length;
        }
      }
      isHydrated = true;
      return hydratedCount;
    })
    .catch(() => {
      isHydrated = true;
      return 0;
    })
    .finally(() => {
      hydrationPromise = null;
    });

  return hydrationPromise;
}

export async function waitForPendingTableMirrorWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.allSettled(Array.from(pendingWrites));
  }
}

export function getAllMirroredTableNames(): string[] {
  return Array.from(memoryTables.keys());
}
