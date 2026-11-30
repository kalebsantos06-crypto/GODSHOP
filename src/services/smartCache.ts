/**
 * GODSHOP Smart Cache & In-Flight Request Coalescing Engine
 *
 * - Eliminates repeated JSON.parse(localStorage.getItem(...)) work inside hot loops.
 * - Deduplicates concurrent identical async read queries (single-flight coalescing).
 * - Provides short-TTL memory cache with deterministic invalidation on writes/sync.
 * - Never serves stale cache when callers request bypassCache (e.g. financial settlements).
 */

const MAX_PARSED_LOCAL_ENTRIES = 120;
const MAX_QUERY_CACHE_ENTRIES = 64;

interface ParsedCacheEntry {
  raw: string | null;
  parsed: any;
  lastAccess: number;
}

interface QueryCacheEntry<T> {
  data: T;
  cachedAt: number;
  ttlMs: number;
}

const parsedLocalCache = new Map<string, ParsedCacheEntry>();
const inFlightReads = new Map<string, Promise<any>>();
const queryCache = new Map<string, QueryCacheEntry<any>>();

function pruneOldest<K, V extends { lastAccess?: number; cachedAt?: number }>(
  map: Map<K, V>,
  maxEntries: number
) {
  if (map.size <= maxEntries) return;
  let oldestKey: K | undefined;
  let oldestTs = Infinity;
  for (const [k, v] of map.entries()) {
    const ts = v.lastAccess ?? v.cachedAt ?? 0;
    if (ts < oldestTs) {
      oldestTs = ts;
      oldestKey = k;
    }
  }
  if (oldestKey !== undefined) {
    map.delete(oldestKey);
  }
}

/**
 * Reads & parses a localStorage JSON value using an in-memory cache verified
 * against the raw string in localStorage (or updated synchronously on write).
 * Note: Returns a shallow reference for read-only iteration; callers must not mutate returned arrays/objects in-place.
 */
export function getCachedLocalJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return fallback;
  }
  try {
    const raw = localStorage.getItem(key);
    const existing = parsedLocalCache.get(key);
    if (existing && existing.raw === raw) {
      existing.lastAccess = Date.now();
      return (existing.parsed as T) ?? fallback;
    }

    if (raw === null || raw === '') {
      parsedLocalCache.set(key, { raw, parsed: fallback, lastAccess: Date.now() });
      pruneOldest(parsedLocalCache, MAX_PARSED_LOCAL_ENTRIES);
      return fallback;
    }

    const parsed = JSON.parse(raw);
    parsedLocalCache.set(key, { raw, parsed, lastAccess: Date.now() });
    pruneOldest(parsedLocalCache, MAX_PARSED_LOCAL_ENTRIES);
    return parsed as T;
  } catch {
    return fallback;
  }
}

/**
 * Updates the in-memory parsed cache immediately after writing to localStorage.
 */
export function primeCachedLocalJson(key: string, raw: string, parsedValue?: any): void {
  try {
    const parsed = parsedValue !== undefined ? parsedValue : JSON.parse(raw);
    parsedLocalCache.set(key, { raw, parsed, lastAccess: Date.now() });
    pruneOldest(parsedLocalCache, MAX_PARSED_LOCAL_ENTRIES);
  } catch {
    parsedLocalCache.delete(key);
  }
}

export function invalidateCachedLocalJson(key?: string): void {
  if (!key) {
    parsedLocalCache.clear();
    return;
  }
  parsedLocalCache.delete(key);
}

/**
 * Coalesces concurrent identical reads and caches recent responses up to `ttlMs`.
 * Financial or critical verification callers can pass `bypassCache: true`.
 */
export async function runCoalescedRead<T>(
  cacheKey: string,
  fetcher: () => Promise<T>,
  options?: { ttlMs?: number; bypassCache?: boolean }
): Promise<T> {
  const ttlMs = options?.ttlMs ?? 8000;
  const bypassCache = Boolean(options?.bypassCache);

  if (!bypassCache && ttlMs > 0) {
    const cached = queryCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < cached.ttlMs) {
      return cached.data as T;
    }
  }

  const existingInFlight = inFlightReads.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight as Promise<T>;
  }

  const promise = fetcher()
    .then((result) => {
      if (ttlMs > 0) {
        queryCache.set(cacheKey, {
          data: result,
          cachedAt: Date.now(),
          ttlMs,
        });
        pruneOldest(queryCache, MAX_QUERY_CACHE_ENTRIES);
      }
      return result;
    })
    .finally(() => {
      inFlightReads.delete(cacheKey);
    });

  inFlightReads.set(cacheKey, promise);
  return promise;
}

export function invalidateReadCache(tableOrPrefix?: string): void {
  if (!tableOrPrefix) {
    queryCache.clear();
    return;
  }
  for (const key of Array.from(queryCache.keys())) {
    if (key === tableOrPrefix || key.startsWith(`${tableOrPrefix}:`)) {
      queryCache.delete(key);
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key) {
      parsedLocalCache.delete(e.key);
      if (e.key.startsWith('db_fallback_')) {
        const table = e.key.replace('db_fallback_', '');
        invalidateReadCache(table);
      }
    } else {
      parsedLocalCache.clear();
      queryCache.clear();
    }
  });
}
