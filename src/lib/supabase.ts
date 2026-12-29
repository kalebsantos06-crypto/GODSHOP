// Cloudflare D1 SQLite & Offline-First Adapter for GODSHOP Pro
// Replaces legacy Supabase client cleanly without breaking existing table/auth call sites.
import { enqueueOfflineOperation } from '../services/syncQueue';

export const DEFAULT_SUPABASE_URL = '';
export const DEFAULT_SUPABASE_ANON_KEY = '';

export const isSupabaseConfigured = () => false;
export const isD1Configured = () => true;
export const checkSupabaseConnection = async () => {
  try {
    const res = await fetch(buildAuthUrl('/api/d1/health'));
    return res.ok;
  } catch {
    return false;
  }
};

export const sanitizeDataForSupabase = (d: any) => d;
export const sanitizeSaleForSupabase = (s: any) => s;
export const sanitizeClientForSupabase = (c: any) => c;

export const clearStaleAuthTokens = () => {
  try {
    localStorage.removeItem('godshop_auth_token');
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('sb-')) {
        localStorage.removeItem(k);
      }
    }
  } catch {}
};

export const setCustomSupabaseCredentials = (url: string, key: string) => {
  try {
    if (url) localStorage.setItem('custom_supabase_url', url);
    if (key) localStorage.setItem('custom_supabase_key', key);
  } catch {}
};

export const clearCustomSupabaseCredentials = () => {
  try {
    localStorage.removeItem('custom_supabase_url');
    localStorage.removeItem('custom_supabase_key');
  } catch {}
};

// --- LOCAL SALTED CRYPTOGRAPHIC PASSWORD VERIFIER (OFFLINE / STATIC FALLBACK) ---
const CREDENTIALS_STORE_KEY = 'godshop_credentials_v2';
const LEGACY_CREDENTIALS_KEY = 'godshop_credentials';
const AUTH_SESSION_TOKEN_KEY = 'godshop_auth_token';
const AUTH_CACHED_USER_KEY = 'auth_cached_user';

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Salted(password: string, salt: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const enc = new TextEncoder();
    const digest = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${password}`));
    return toHex(digest);
  }
  // Fallback for non-secure contexts where crypto.subtle is unavailable
  let h = 2166136261;
  const input = `${salt}:${password}`;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function randomSalt(): string {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint8Array(12);
    crypto.getRandomValues(arr);
    return toHex(arr.buffer);
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export async function saveOfflineVerifier(email: string, password: string): Promise<void> {
  try {
    const normalized = email.trim().toLowerCase();
    if (!normalized || !password) return;
    const raw = localStorage.getItem(CREDENTIALS_STORE_KEY);
    const store = raw ? JSON.parse(raw) : {};
    const salt = randomSalt();
    const hash = await sha256Salted(password, salt);
    store[normalized] = { salt, hash, updatedAt: new Date().toISOString() };
    localStorage.setItem(CREDENTIALS_STORE_KEY, JSON.stringify(store));
  } catch {}
}

export async function verifyOfflinePassword(
  email: string,
  password: string,
  allowCreateIfMissing = true
): Promise<{ ok: boolean; reason?: string }> {
  try {
    const normalized = email.trim().toLowerCase();
    if (!normalized || !password) return { ok: false, reason: 'Informe e-mail e senha.' };

    const rawV2 = localStorage.getItem(CREDENTIALS_STORE_KEY);
    const storeV2 = rawV2 ? JSON.parse(rawV2) : {};

    if (storeV2[normalized]?.salt && storeV2[normalized]?.hash) {
      const candidate = await sha256Salted(password, storeV2[normalized].salt);
      if (candidate === storeV2[normalized].hash) {
        return { ok: true };
      }
      return { ok: false, reason: 'E-mail ou senha incorretos.' };
    }

    // Check legacy plaintext credentials and upgrade automatically if matched
    const rawLegacy = localStorage.getItem(LEGACY_CREDENTIALS_KEY);
    const legacy = rawLegacy ? JSON.parse(rawLegacy) : {};
    if (legacy[normalized]) {
      if (legacy[normalized] === password) {
        await saveOfflineVerifier(normalized, password);
        return { ok: true };
      }
      return { ok: false, reason: 'E-mail ou senha incorretos.' };
    }

    if (allowCreateIfMissing) {
      await saveOfflineVerifier(normalized, password);
      return { ok: true };
    }

    return { ok: false, reason: 'Conecte-se à internet para autenticar este usuário pela primeira vez.' };
  } catch {
    return { ok: false, reason: 'Falha ao validar credenciais locais.' };
  }
}

const PRODUCTION_CLOUD_URL = 'https://godshop.pages.dev';

function getApiBase(): string {
  if (typeof window === 'undefined') return PRODUCTION_CLOUD_URL;
  try {
    const customServer = localStorage.getItem('custom_cloud_server_url');
    const origin = window.location.origin || '';
    const isCapacitorNative =
      Boolean((window as any).Capacitor?.isNativePlatform?.()) ||
      origin.startsWith('capacitor:') ||
      origin.startsWith('file:') ||
      ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
        !window.location.port);
    const isHttpOrigin = !isCapacitorNative && Boolean(origin) && origin.startsWith('http');
    if (
      customServer &&
      customServer.startsWith('http') &&
      !(origin.startsWith('https://') && customServer.startsWith('http://'))
    ) {
      return customServer.replace(/\/$/, '');
    }
    if (isHttpOrigin) return origin.replace(/\/$/, '');
    const customDomain = localStorage.getItem('custom_app_domain');
    if (customDomain && customDomain.startsWith('http')) {
      return customDomain.replace(/\/$/, '');
    }
  } catch {}
  return PRODUCTION_CLOUD_URL;
}

function getApiBases(): string[] {
  const primary = getApiBase();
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
}

function buildAuthUrl(path: string): string {
  const base = getApiBase();
  return base ? `${base}${path}` : path;
}

type AuthListener = (event: string, session: any) => void;
const authListeners = new Set<AuthListener>();

function notifyAuthListeners(event: string, session: any) {
  authListeners.forEach((cb) => {
    try {
      cb(event, session);
    } catch {}
  });
}

function getStoredUser(): any | null {
  try {
    const raw = localStorage.getItem(AUTH_CACHED_USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function getStoredToken(): string | null {
  try {
    return localStorage.getItem(AUTH_SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

export async function performD1AuthRequest(
  endpoint: '/api/auth/login' | '/api/auth/register',
  email: string,
  password: string
): Promise<{ user: any | null; token?: string | null; error: any; fallbackUsed?: boolean }> {
  const formattedEmail = email.trim().toLowerCase();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;

  try {
    const res = await fetch(buildAuthUrl(endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email: formattedEmail, password }),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (timer) clearTimeout(timer);

    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');

    if (res.ok && isJson) {
      const payload = await res.json();
      if (payload?.user) {
        if (payload.token) {
          try { localStorage.setItem(AUTH_SESSION_TOKEN_KEY, payload.token); } catch {}
        }
        await saveOfflineVerifier(formattedEmail, password);
        return { user: payload.user, token: payload.token || null, error: null };
      }
    }

    // Explicit authentication rejection (401 / 409 / 400): do NOT bypass password check
    if (res.status === 401 || res.status === 409 || res.status === 400) {
      const errJson = isJson ? await res.json().catch(() => ({})) : {};
      return {
        user: null,
        error: { message: errJson?.error || 'E-mail ou senha incorretos.', code: errJson?.code },
      };
    }

    // Static / unbound Pages fallback (404, 405, 503 missing DB binding, non-JSON HTML rewrite, etc.)
  } catch {
    if (timer) clearTimeout(timer);
    // Network error ("Failed to fetch") / offline / timeout -> fall through cleanly to offline verifier
  }

  const check = await verifyOfflinePassword(formattedEmail, password, endpoint === '/api/auth/register');
  if (!check.ok) {
    return { user: null, error: { message: check.reason || 'E-mail ou senha incorretos.' } };
  }

  const fallbackUser = {
    id: 'usr-' + btoa(unescape(encodeURIComponent(formattedEmail))).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24),
    email: formattedEmail,
    aud: 'authenticated',
    role: 'authenticated',
    created_at: new Date().toISOString(),
  };
  return { user: fallbackUser, token: null, error: null, fallbackUsed: true };
}

// --- D1 / LOCALSTORAGE TABLE QUERY BUILDER ---
function readLocalTable(table: string): any[] {
  try {
    const raw = localStorage.getItem(`db_fallback_${table}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalTable(table: string, rows: any[]) {
  try {
    localStorage.setItem(`db_fallback_${table}`, JSON.stringify(rows));
  } catch {}
}

class D1TableQueryBuilder implements PromiseLike<{ data: any; error: any; count?: number | null }> {
  private table: string;
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private payload: any = null;
  private filters: Array<(row: any) => boolean> = [];
  private eqPairs: Array<[string, any]> = [];
  private orderBy: { col: string; asc: boolean } | null = null;
  private limitCount: number | null = null;
  private singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
  private headOnly = false;
  private countRequested = false;

  constructor(table: string) {
    this.table = table;
  }

  select(_cols = '*', opts?: { count?: string; head?: boolean }) {
    if (this.op === 'select') {
      this.op = 'select';
    }
    if (opts?.count) this.countRequested = true;
    if (opts?.head) this.headOnly = true;
    return this;
  }

  insert(values: any) {
    this.op = 'insert';
    this.payload = Array.isArray(values) ? values : [values];
    return this;
  }

  upsert(values: any, _opts?: any) {
    this.op = 'upsert';
    this.payload = Array.isArray(values) ? values : [values];
    return this;
  }

  update(values: any) {
    this.op = 'update';
    this.payload = values;
    return this;
  }

  delete() {
    this.op = 'delete';
    return this;
  }

  eq(col: string, val: any) {
    this.eqPairs.push([col, val]);
    this.filters.push((row) => row?.[col] === val);
    return this;
  }

  neq(col: string, val: any) {
    this.filters.push((row) => row?.[col] !== val);
    return this;
  }

  in(col: string, vals: any[]) {
    const set = new Set(vals || []);
    this.filters.push((row) => set.has(row?.[col]));
    return this;
  }

  ilike(col: string, pattern: string) {
    const clean = String(pattern || '').replace(/^%+|%+$/g, '').toLowerCase();
    this.filters.push((row) => String(row?.[col] || '').toLowerCase().includes(clean));
    return this;
  }

  like(col: string, pattern: string) {
    const clean = String(pattern || '').replace(/^%+|%+$/g, '');
    this.filters.push((row) => String(row?.[col] || '').includes(clean));
    return this;
  }

  gt(col: string, val: any) {
    this.filters.push((row) => row?.[col] > val);
    return this;
  }

  gte(col: string, val: any) {
    this.filters.push((row) => row?.[col] >= val);
    return this;
  }

  lt(col: string, val: any) {
    this.filters.push((row) => row?.[col] < val);
    return this;
  }

  lte(col: string, val: any) {
    this.filters.push((row) => row?.[col] <= val);
    return this;
  }

  is(col: string, val: any) {
    this.filters.push((row) => (val === null ? row?.[col] == null : row?.[col] === val));
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }) {
    this.orderBy = { col, asc: opts?.ascending !== false };
    return this;
  }

  limit(n: number) {
    this.limitCount = n;
    return this;
  }

  single() {
    this.singleMode = 'single';
    return this;
  }

  maybeSingle() {
    this.singleMode = 'maybeSingle';
    return this;
  }

  private async execute(): Promise<{ data: any; error: any; count?: number | null }> {
    try {
      const bases = getApiBases();
      const now = new Date().toISOString();

      if (this.op === 'select') {
        let rows: any[] = [];
        let loadedFromApi = false;
        if ((this.table === 'public_sales' || this.table === 'public_clients') && bases.length > 1) {
          const mergedById = new Map<string, any>();
          await Promise.all(
            bases.map(async (base) => {
              try {
                const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                const timer = ctrl ? setTimeout(() => ctrl.abort(), 7000) : null;
                const res = await fetch(`${base}/api/cloud-db/${encodeURIComponent(this.table)}`, {
                  cache: 'no-store',
                  ...(ctrl ? { signal: ctrl.signal } : {}),
                }).finally(() => {
                  if (timer) clearTimeout(timer);
                });
                const ct = res.headers.get('content-type') || '';
                if (res.ok && ct.includes('application/json')) {
                  const json = await res.json();
                  if (Array.isArray(json?.data)) {
                    loadedFromApi = true;
                    for (const row of json.data) {
                      if (!row?.id) continue;
                      const prev = mergedById.get(row.id);
                      if (!prev) {
                        mergedById.set(row.id, row);
                      } else {
                        const rowHasSig = Boolean(row.signature_data || row.signed_at || row.sale_data?.signature_data || row.sale_data?.signatureInfo?.signature_data);
                        const prevHasSig = Boolean(prev.signature_data || prev.signed_at || prev.sale_data?.signature_data || prev.sale_data?.signatureInfo?.signature_data);
                        if (rowHasSig && !prevHasSig) {
                          mergedById.set(row.id, { ...prev, ...row });
                        } else if (!rowHasSig && prevHasSig) {
                          mergedById.set(row.id, { ...row, ...prev });
                        } else {
                          const rowTime = new Date(row.updated_at || row.created_at || 0).getTime() || 0;
                          const prevTime = new Date(prev.updated_at || prev.created_at || 0).getTime() || 0;
                          mergedById.set(row.id, rowTime >= prevTime ? { ...prev, ...row } : { ...row, ...prev });
                        }
                      }
                    }
                  }
                }
              } catch {}
            })
          );
          if (loadedFromApi) {
            rows = Array.from(mergedById.values());
          }
        } else {
          for (const base of bases) {
            try {
              const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
              const timer = ctrl ? setTimeout(() => ctrl.abort(), 7000) : null;
              const res = await fetch(`${base}/api/cloud-db/${encodeURIComponent(this.table)}`, {
                cache: 'no-store',
                ...(ctrl ? { signal: ctrl.signal } : {}),
              }).finally(() => {
                if (timer) clearTimeout(timer);
              });
              const ct = res.headers.get('content-type') || '';
              if (res.ok && ct.includes('application/json')) {
                const json = await res.json();
                if (Array.isArray(json?.data)) {
                  rows = json.data;
                  loadedFromApi = true;
                  break;
                }
              }
            } catch {}
          }
        }

        if (!loadedFromApi) {
          rows = readLocalTable(this.table);
        }

        let filtered = this.filters.length > 0 ? rows.filter((r) => this.filters.every((fn) => fn(r))) : [...rows];

        if (this.orderBy) {
          const { col, asc } = this.orderBy;
          filtered.sort((a, b) => {
            const av = a?.[col] ?? '';
            const bv = b?.[col] ?? '';
            if (av < bv) return asc ? -1 : 1;
            if (av > bv) return asc ? 1 : -1;
            return 0;
          });
        }

        const totalCount = filtered.length;
        if (this.limitCount !== null) {
          filtered = filtered.slice(0, this.limitCount);
        }

        if (this.headOnly) {
          return { data: null, error: null, count: this.countRequested ? totalCount : null };
        }
        if (this.singleMode === 'single' || this.singleMode === 'maybeSingle') {
          return { data: filtered[0] || null, error: null, count: this.countRequested ? totalCount : null };
        }
        return { data: filtered, error: null, count: this.countRequested ? totalCount : null };
      }

      if (this.op === 'insert' || this.op === 'upsert') {
        const items: any[] = (this.payload || []).map((item: any) => ({
          ...item,
          id: item?.id || `${this.table}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          created_at: item?.created_at || now,
          updated_at: item?.updated_at || now,
        }));

        const local = readLocalTable(this.table);
        for (const item of items) {
          const idx = local.findIndex((r) => r?.id === item.id);
          if (idx >= 0) local[idx] = { ...local[idx], ...item };
          else local.unshift(item);

          const results = await Promise.all(
            bases.map(async (base) => {
              try {
                const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                const timer = ctrl ? setTimeout(() => ctrl.abort(), 9000) : null;
                const res = await fetch(`${base}/api/cloud-db/${encodeURIComponent(this.table)}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(item),
                  ...(ctrl ? { signal: ctrl.signal } : {}),
                }).finally(() => {
                  if (timer) clearTimeout(timer);
                });
                return res.ok;
              } catch {
                return false;
              }
            })
          );
          if (!results.some(Boolean)) {
            enqueueOfflineOperation(this.table, 'upsert', item);
          }
        }
        writeLocalTable(this.table, local);

        if (this.singleMode === 'single' || this.singleMode === 'maybeSingle') {
          return { data: items[0] || null, error: null };
        }
        return { data: items, error: null };
      }

      if (this.op === 'update') {
        const local = readLocalTable(this.table);
        const updatedRows: any[] = [];
        for (let i = 0; i < local.length; i++) {
          if (this.filters.every((fn) => fn(local[i]))) {
            local[i] = { ...local[i], ...this.payload, updated_at: this.payload?.updated_at || now };
            updatedRows.push(local[i]);
            if (local[i]?.id) {
              const rowToSync = local[i];
              const results = await Promise.all(
                bases.map(async (base) => {
                  try {
                    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                    const timer = ctrl ? setTimeout(() => ctrl.abort(), 9000) : null;
                    const res = await fetch(
                      `${base}/api/cloud-db/${encodeURIComponent(this.table)}/${encodeURIComponent(rowToSync.id)}`,
                      {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(rowToSync),
                        ...(ctrl ? { signal: ctrl.signal } : {}),
                      }
                    ).finally(() => {
                      if (timer) clearTimeout(timer);
                    });
                    return res.ok;
                  } catch {
                    return false;
                  }
                })
              );
              if (!results.some(Boolean)) {
                enqueueOfflineOperation(this.table, 'upsert', rowToSync);
              }
            }
          }
        }
        writeLocalTable(this.table, local);

        // If no local copy matched an eq('id', ...) filter, still forward PUT to D1 API
        const idEq = this.eqPairs.find(([c]) => c === 'id');
        if (updatedRows.length === 0 && idEq?.[1]) {
          const targetId = String(idEq[1]);
          const stampedPatch = { ...this.payload, id: targetId, updated_at: this.payload?.updated_at || now };
          const results = await Promise.all(
            bases.map(async (base) => {
              try {
                const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                const timer = ctrl ? setTimeout(() => ctrl.abort(), 9000) : null;
                const res = await fetch(
                  `${base}/api/cloud-db/${encodeURIComponent(this.table)}/${encodeURIComponent(targetId)}`,
                  {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(stampedPatch),
                    ...(ctrl ? { signal: ctrl.signal } : {}),
                  }
                ).finally(() => {
                  if (timer) clearTimeout(timer);
                });
                return res.ok;
              } catch {
                return false;
              }
            })
          );
          if (!results.some(Boolean)) {
            enqueueOfflineOperation(this.table, 'update', stampedPatch);
          }
        }

        if (this.singleMode === 'single' || this.singleMode === 'maybeSingle') {
          return { data: updatedRows[0] || null, error: null };
        }
        return { data: updatedRows, error: null };
      }

      if (this.op === 'delete') {
        const local = readLocalTable(this.table);
        const toKeep: any[] = [];
        const deletedIds: string[] = [];

        for (const r of local) {
          if (this.filters.length === 0 || this.filters.every((fn) => fn(r))) {
            if (r?.id) deletedIds.push(String(r.id));
          } else {
            toKeep.push(r);
          }
        }
        writeLocalTable(this.table, toKeep);

        const idEq = this.eqPairs.find(([c]) => c === 'id');
        if (idEq?.[1] && !deletedIds.includes(String(idEq[1]))) {
          deletedIds.push(String(idEq[1]));
        }

        for (const delId of deletedIds) {
          const results = await Promise.all(
            bases.map(async (base) => {
              try {
                const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                const timer = ctrl ? setTimeout(() => ctrl.abort(), 9000) : null;
                const res = await fetch(
                  `${base}/api/cloud-db/${encodeURIComponent(this.table)}/${encodeURIComponent(delId)}`,
                  {
                    method: 'DELETE',
                    ...(ctrl ? { signal: ctrl.signal } : {}),
                  }
                ).finally(() => {
                  if (timer) clearTimeout(timer);
                });
                return res.ok || res.status === 404;
              } catch {
                return false;
              }
            })
          );
          if (!results.some(Boolean)) {
            enqueueOfflineOperation(this.table, 'delete', { id: delId });
          }
        }

        return { data: [], error: null };
      }

      return { data: null, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err?.message || 'Erro ao acessar banco D1/Local.' } };
    }
  }

  then<TResult1 = { data: any; error: any; count?: number | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any; count?: number | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export const supabase = {
  auth: {
    getSession: async () => {
      try {
        const token = getStoredToken();
        const cachedUser = getStoredUser();
        const res = await fetch(buildAuthUrl('/api/auth/session'), {
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const json = await res.json();
          if (json?.user) {
            return { data: { session: json.session || { access_token: token || 'd1', user: json.user } }, error: null };
          }
        }
        if (cachedUser) {
          return { data: { session: { access_token: token || 'local', user: cachedUser } }, error: null };
        }
      } catch {}
      const cached = getStoredUser();
      return {
        data: { session: cached ? { access_token: 'local', user: cached } : null },
        error: null,
      };
    },

    getUser: async () => {
      const user = getStoredUser();
      return { data: { user }, error: null };
    },

    onAuthStateChange: (callback: AuthListener) => {
      authListeners.add(callback);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              authListeners.delete(callback);
            },
          },
        },
      };
    },

    signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
      const res = await performD1AuthRequest('/api/auth/login', email, password);
      if (res.user) {
        const session = { access_token: res.token || 'd1', user: res.user };
        notifyAuthListeners('SIGNED_IN', session);
        return { data: { user: res.user, session }, error: null };
      }
      return { data: { user: null, session: null }, error: res.error };
    },

    signUp: async ({ email, password }: { email: string; password: string }) => {
      const res = await performD1AuthRequest('/api/auth/register', email, password);
      if (res.user) {
        const session = { access_token: res.token || 'd1', user: res.user };
        notifyAuthListeners('SIGNED_IN', session);
        return { data: { user: res.user, session }, error: null };
      }
      return { data: { user: null, session: null }, error: res.error };
    },

    updateUser: async ({ password }: { password?: string }) => {
      if (!password) return { data: { user: getStoredUser() }, error: null };
      const cached = getStoredUser();
      const email = cached?.email || localStorage.getItem('godshop_saved_email') || 'admin@godshop.com';
      await saveOfflineVerifier(email, password);
      try {
        const token = getStoredToken();
        await fetch(buildAuthUrl('/api/auth/update-password'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          credentials: 'include',
          body: JSON.stringify({ email, password }),
        });
      } catch {}
      return { data: { user: cached }, error: null };
    },

    signOut: async (_opts?: any) => {
      const token = getStoredToken();
      clearStaleAuthTokens();
      try {
        await fetch(buildAuthUrl('/api/auth/logout'), {
          method: 'POST',
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
      } catch {}
      notifyAuthListeners('SIGNED_OUT', null);
      return { error: null };
    },
  },

  from: (table: string) => new D1TableQueryBuilder(table),

  rpc: async (_fn: string, args: any = {}) => {
    try {
      if (_fn === 'rpc_merge_sale_payments' && args?.p_sale_id) {
        const sales = readLocalTable('sales');
        const idx = sales.findIndex((s) => s?.id === args.p_sale_id);
        if (idx >= 0) {
          sales[idx] = {
            ...sales[idx],
            installments_paid: args.p_installments_paid ?? sales[idx].installments_paid,
            custom_payments: args.p_custom_payments ?? args.p_new_payments ?? sales[idx].custom_payments,
            updated_at: new Date().toISOString(),
          };
          writeLocalTable('sales', sales);
          const bases = getApiBases();
          const results = await Promise.all(
            bases.map(async (base) => {
              try {
                const res = await fetch(`${base}/api/cloud-db/sales/${encodeURIComponent(args.p_sale_id)}`, {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(sales[idx]),
                });
                return res.ok;
              } catch {
                return false;
              }
            })
          );
          if (!results.some(Boolean)) {
            enqueueOfflineOperation('sales', 'upsert', sales[idx]);
          }
        }
      }
      return { data: null, error: null };
    } catch (err: any) {
      return { data: null, error: { message: err?.message || 'RPC error' } };
    }
  },

  channel: (_name: string) => {
    const ch: any = {
      on: (_event: any, _filter: any, _cb?: any) => ch,
      subscribe: (cb?: (status: string, err?: any) => void) => {
        if (typeof cb === 'function') {
          setTimeout(() => cb('SUBSCRIBED'), 0);
        }
        return ch;
      },
      unsubscribe: async () => 'ok',
    };
    return ch;
  },

  removeChannel: async (_ch: any) => 'ok',

  storage: {
    createBucket: async (_bucketName?: string, _opts?: any) => ({ data: null, error: null }),
    from: (_bucket: string) => ({
      upload: async (_path?: string, _file?: any, _opts?: any) => ({
        data: null,
        error: { message: 'Use base64 inline fallback' },
      }),
      createSignedUrl: async (path: string, _expiresIn?: number) => ({
        data: { signedUrl: path },
        error: null,
      }),
      getPublicUrl: (path: string) => ({ data: { publicUrl: path } }),
    }),
  },
};
