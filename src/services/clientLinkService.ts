import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { getBaseUrl } from '../utils/url';
import { safeFetchJson } from '../lib/safeFetch';
import { getCloudApiUrl, canAttemptCloudApi, markCloudApiStatus } from './db';

export interface RemoteClientPayload {
  id?: string;
  name: string;
  phone: string;
  cpf?: string;
  birth_date?: string;
  email?: string;
  address?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  documento_url?: string;
  foto_cliente_url?: string;
  foto_cliente_capturada_em?: string;
  assinatura_base64?: string;
  token_cadastro?: string;
  token_utilizado?: boolean;
  token_expira_em?: string;
  security_uuid?: string;
  security_ip?: string;
  security_browser?: string;
  security_os?: string;
  security_device?: string;
  created_at?: string;
  updated_at?: string;
}

export interface GeneratedTokenResult {
  token: string;
  link: string;
  expiresAt: string;
}

export interface TokenValidationResult {
  valid: boolean;
  userId?: string;
  expiresAt?: string;
  error?: string;
}

const LOCAL_TOKENS_STORAGE_KEY = 'godshop_public_tokens';
const LOCAL_PENDING_CLIENTS_KEY = 'godshop_pending_remote_clients';
const DISMISSED_CLIENTS_KEY = 'godshop_dismissed_remote_clients';

// Helper to read dismissed client IDs and tokens
export function getDismissedClientIds(): string[] {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED_CLIENTS_KEY) || '[]');
  } catch {
    return [];
  }
}

// Helper to persistently record dismissed/handled client IDs or tokens
export function recordDismissedClientIds(ids: string[]) {
  if (!ids || !Array.isArray(ids) || ids.length === 0) return;
  try {
    const current = getDismissedClientIds();
    let updated = false;
    for (const rawId of ids) {
      const id = String(rawId || '').trim();
      if (id && !current.includes(id)) {
        current.push(id);
        updated = true;
      }
    }
    if (updated) {
      // Keep up to 2000 historical IDs to prevent memory growth
      localStorage.setItem(DISMISSED_CLIENTS_KEY, JSON.stringify(current.slice(-2000)));
    }
  } catch (e) {
    console.warn('Could not record dismissed client IDs:', e);
  }
}

const isValidUuid = (id?: string | null): boolean => {
  if (!id) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
};

// Helper to read local tokens
function getStoredTokens(): Record<string, any> {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_TOKENS_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

// Helper to save local tokens
function saveStoredTokens(tokens: Record<string, any>) {
  try {
    localStorage.setItem(LOCAL_TOKENS_STORAGE_KEY, JSON.stringify(tokens));
  } catch (e) {
    console.warn('Could not save tokens to localStorage:', e);
  }
}

/**
 * Generates a unique, single-use client registration link.
 * Works seamlessly on Cloudflare Pages, Android APK (Capacitor), and Node server.
 */
export async function generateRegistrationLink(userId: string): Promise<GeneratedTokenResult> {
  const safeUserId = userId || 'admin-godshop';
  const effectiveUuid = isValidUuid(safeUserId) ? safeUserId : 'df9c4051-e407-4fe4-8978-a6b9e6140ed9';

  // 1. Generate unique random UUID token
  const tokenUuid = `link-${Date.now()}-${Math.random().toString(36).substring(2, 11)}-${Math.random().toString(36).substring(2, 11)}`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // 24 hours
  const createdAt = new Date().toISOString();

  const tokenRecord = {
    token: tokenUuid,
    userId: effectiveUuid,
    user_id: effectiveUuid,
    used: false,
    expiresAt,
    expires_at: expiresAt,
    createdAt,
    created_at: createdAt
  };

  // 2. Always persist locally
  const currentTokens = getStoredTokens();
  currentTokens[tokenUuid] = tokenRecord;
  saveStoredTokens(currentTokens);

  // 3. Persist to Cloudflare D1 backend with the tokenUuid (3.5s timeout fallback for offline)
  let activeTokenUuid = tokenUuid;
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tId = ctrl ? setTimeout(() => ctrl.abort(), 3500) : null;
    const res = await fetch(getCloudApiUrl('/api/tokens/generate'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: effectiveUuid,
        token: tokenUuid,
        expiresAt
      }),
      ...(ctrl ? { signal: ctrl.signal } : {})
    });
    if (tId) clearTimeout(tId);
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data && typeof data.token === 'string' && data.token.trim()) {
        activeTokenUuid = data.token.trim();
        currentTokens[activeTokenUuid] = {
          ...tokenRecord,
          token: activeTokenUuid
        };
        saveStoredTokens(currentTokens);
      }
    }
  } catch {
    // Offline/local fallback remains intact via link- token + ref params
  }

  // 4. Construct public link including both token and ref for maximum resilience
  const baseUrl = getBaseUrl();
  const link = `${baseUrl}/#/cadastro-cliente?token=${encodeURIComponent(activeTokenUuid)}&ref=${encodeURIComponent(effectiveUuid)}`;

  return {
    token: activeTokenUuid,
    link,
    expiresAt
  };
}

/**
 * Validates a client registration link token when opened by a customer.
 */
export async function validateRegistrationToken(
  tokenParam?: string | null,
  refParam?: string | null
): Promise<TokenValidationResult> {
  const activeToken = tokenParam?.trim();
  const activeRef = refParam?.trim();

  if (!activeToken && !activeRef) {
    return {
      valid: false,
      error: 'Nenhum código de cadastro ou vendedor foi fornecido no link.'
    };
  }

  // If a token is provided, check Supabase first
  if (activeToken && isSupabaseConfigured()) {
    try {
      const { data, error } = await supabase
        .from('public_tokens')
        .select('*')
        .eq('token', activeToken)
        .maybeSingle();

      if (!error && data) {
        if (data.used) {
          return {
            valid: false,
            error: 'Este link já foi utilizado para realizar o cadastro.'
          };
        }
        if (data.expires_at && new Date(data.expires_at) < new Date()) {
          return {
            valid: false,
            error: 'Este link expirou. Por favor, solicite um novo link à loja.'
          };
        }
        return {
          valid: true,
          userId: data.user_id || activeRef,
          expiresAt: data.expires_at
        };
      }
    } catch (err) {
      console.warn('Supabase token validation notice:', err);
    }
  }

  // Attempt Cloudflare D1 / Express API validation first (single source of truth for used/expired state)
  if (activeToken || activeRef) {
    try {
      const qs = new URLSearchParams();
      if (activeToken) qs.set('token', activeToken);
      if (activeRef) qs.set('ref', activeRef);
      const serverRes = await safeFetchJson<any>(getCloudApiUrl(`/api/tokens/validate?${qs.toString()}`));
      if (serverRes && typeof serverRes.valid === 'boolean') {
        if (serverRes.valid) {
          return {
            valid: true,
            userId: serverRes.userId || activeRef,
            expiresAt: serverRes.expiresAt
          };
        }
        // If the server confirms this token was ALREADY USED or EXPIRED, respect that immediately!
        const errMsg = String(serverRes.error || '').toLowerCase();
        if (errMsg.includes('utilizado') || errMsg.includes('expirou') || errMsg.includes('já foi') || errMsg.includes('used')) {
          return {
            valid: false,
            error: serverRes.error || 'Este link já foi utilizado para realizar o cadastro.'
          };
        }
        // If server returned generic "inválido" because token wasn't pre-populated in this node,
        // proceed to verify token structure, expiration, and ref parameter below.
      }
    } catch {}
  }

  // Check local storage tokens (for same-device testing or offline fallback)
  if (activeToken) {
    const localTokens = getStoredTokens();
    const tData = localTokens[activeToken];
    if (tData) {
      if (tData.used) {
        return {
          valid: false,
          error: 'Este link já foi utilizado para realizar o cadastro.'
        };
      }
      if (tData.expiresAt && new Date(tData.expiresAt) < new Date()) {
        return {
          valid: false,
          error: 'Este link expirou. Por favor, solicite um novo link à loja.'
        };
      }
      return {
        valid: true,
        userId: tData.userId || tData.user_id || activeRef,
        expiresAt: tData.expiresAt
      };
    }
  }

  // Fallback: If refParam or valid `link-...` token format is present
  if (activeRef || (activeToken && activeToken.startsWith('link-'))) {
    // If token embeds a timestamp (e.g., link-1795814313377-...), check 48h validity
    if (activeToken && activeToken.startsWith('link-')) {
      const match = activeToken.match(/^link-(\d+)/);
      if (match && match[1]) {
        const tokenTime = Number(match[1]);
        if (!isNaN(tokenTime) && tokenTime > 1600000000000) {
          const hoursOld = (Date.now() - tokenTime) / (1000 * 60 * 60);
          if (hoursOld > 48) {
            return {
              valid: false,
              error: 'Este link expirou por ter mais de 48 horas. Solicite um novo link à loja.'
            };
          }
        }
      }
    }
    return {
      valid: true,
      userId: activeRef || 'df9c4051-e407-4fe4-8978-a6b9e6140ed9',
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    };
  }

  return {
    valid: false,
    error: 'Link de cadastro não encontrado ou expirado.'
  };
}

/**
 * Submits remote client self-registration form.
 * Directly inserts into Supabase public_clients, marks token as used,
 * and notifies fallback backend if available.
 */
export async function submitClientRemoteRegistration(
  merchantId: string,
  clientData: RemoteClientPayload,
  token?: string
): Promise<{ success: boolean; clientId: string }> {
  const newClientId = clientData.id || `remote-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  const effectiveMerchantUuid = isValidUuid(merchantId) ? merchantId : 'df9c4051-e407-4fe4-8978-a6b9e6140ed9';

  const finalRecord: RemoteClientPayload = {
    ...clientData,
    id: newClientId,
    token_cadastro: token || '',
    token_utilizado: true,
    token_expira_em: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    created_at: new Date().toISOString()
  };

  // 1. Save directly to Supabase public_clients table (resilient to missing optional columns)
  if (isSupabaseConfigured()) {
    try {
      const attemptInsert = async (payloadToTry: any) => {
        const cleanPayload = { ...payloadToTry };
        for (let attempt = 0; attempt < 8; attempt++) {
          const { error } = await supabase.from('public_clients').insert([cleanPayload]);
          if (!error) return true;
          const msg = String(error.message || '');
          const pgrstMatch = msg.match(/Could not find the '([^']+)' column/i);
          const pgMatch = msg.match(/"([^"]+)"/) || msg.match(/column ['"](.+?)['"]/i);
          const missingCol = pgrstMatch?.[1] || pgMatch?.[1];
          if (missingCol && missingCol in cleanPayload) {
            delete cleanPayload[missingCol];
            continue;
          }
          return false;
        }
        return false;
      };

      const insertedWithUser = await attemptInsert({
        ...finalRecord,
        user_id: effectiveMerchantUuid
      });

      if (!insertedWithUser) {
        await attemptInsert({
          ...finalRecord,
          user_id: null
        });
      }

      if (token) {
        try {
          await supabase.from('public_tokens').update({
            used: true,
            used_at: new Date().toISOString(),
            client_data: finalRecord
          }).eq('token', token);
        } catch (e) {}
      }
    } catch (e) {
      console.warn('Supabase public_clients insert exception:', e);
    }
  }

  // 2. Mark local token as used if present
  if (token) {
    const localTokens = getStoredTokens();
    if (localTokens[token]) {
      localTokens[token].used = true;
      localTokens[token].usedAt = new Date().toISOString();
      localTokens[token].clientData = finalRecord;
      saveStoredTokens(localTokens);
    }
  }

  // 3. Submit to Cloudflare D1 / Express backend
  const res = await fetch(getCloudApiUrl('/api/public-clients'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: effectiveMerchantUuid,
      client: finalRecord,
      token
    })
  }).catch(() => null);

  if (res && res.status >= 400 && res.status < 500) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson?.error || 'Este link já foi utilizado ou é inválido.');
  }

  // 4. Save to local pending backup
  try {
    const pendingList: any[] = JSON.parse(localStorage.getItem(LOCAL_PENDING_CLIENTS_KEY) || '[]');
    pendingList.push({ ...finalRecord, user_id: effectiveMerchantUuid });
    localStorage.setItem(LOCAL_PENDING_CLIENTS_KEY, JSON.stringify(pendingList));
  } catch (e) {}

  return {
    success: true,
    clientId: newClientId
  };
}

/**
 * Fetches pending remote client registrations for the merchant dashboard.
 * Queries local storage and Cloudflare D1 / Express backend,
 * and strictly filters out any registrations that have been accepted, rejected, or dismissed.
 */
const PENDING_DISMISS_SYNC_KEY = 'godshop_pending_dismiss_sync';
const dismissedMemorySet = new Set<string>();
let pendingClientsInFlight: Promise<any[]> | null = null;
let lastPendingClientsTs = 0;
let lastPendingClientsCache: any[] = [];
let dismissMutationVersion = 0;

function collectDismissedSet(): Set<string> {
  const combined = new Set<string>(dismissedMemorySet);
  const stored = getDismissedClientIds();
  for (const id of stored) {
    const clean = String(id || '').trim();
    if (clean) combined.add(clean);
  }
  return combined;
}

function isRemoteItemDismissed(item: any, dismissedSet?: Set<string>): boolean {
  if (!item) return true;
  const set = dismissedSet || collectDismissedSet();
  const itemId = item.id ? String(item.id).trim() : '';
  const itemTokCad = item.token_cadastro ? String(item.token_cadastro).trim() : '';
  const itemTok = item.token ? String(item.token).trim() : '';
  if (itemId && set.has(itemId)) return true;
  if (itemTokCad && set.has(itemTokCad)) return true;
  if (itemTok && set.has(itemTok)) return true;
  return false;
}

function getPendingDismissSyncIds(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_DISMISS_SYNC_KEY) || '[]');
    return Array.isArray(raw) ? raw.map((v) => String(v || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function savePendingDismissSyncIds(ids: string[]) {
  try {
    const unique = Array.from(new Set(ids.map((v) => String(v || '').trim()).filter(Boolean))).slice(-500);
    if (unique.length === 0) {
      localStorage.removeItem(PENDING_DISMISS_SYNC_KEY);
    } else {
      localStorage.setItem(PENDING_DISMISS_SYNC_KEY, JSON.stringify(unique));
    }
  } catch {}
}

async function flushPendingDismissSync(userId?: string, extraIds: string[] = []): Promise<void> {
  const queued = getPendingDismissSyncIds();
  const merged = Array.from(new Set([...queued, ...extraIds].map((v) => String(v || '').trim()).filter(Boolean)));
  if (merged.length === 0) return;

  try {
    const syncUrl = getCloudApiUrl('/api/public-clients/sync-done');
    const res = await fetch(syncUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userId || 'admin', clientIds: merged }),
    });
    if (res.ok) {
      const stillQueued = getPendingDismissSyncIds().filter((id) => !merged.includes(id));
      savePendingDismissSyncIds(stillQueued);
    } else {
      savePendingDismissSyncIds(merged);
    }
  } catch {
    savePendingDismissSyncIds(merged);
  }
}

export async function fetchPendingRemoteClients(userId?: string, forceRefresh = false): Promise<any[]> {
  if (pendingClientsInFlight) {
    const inFlightResult = await pendingClientsInFlight;
    const latestSet = collectDismissedSet();
    return inFlightResult.filter((item) => !isRemoteItemDismissed(item, latestSet));
  }

  if (!forceRefresh && Date.now() - lastPendingClientsTs < 15000) {
    const latestSet = collectDismissedSet();
    const filteredCache = lastPendingClientsCache.filter((item) => !isRemoteItemDismissed(item, latestSet));
    lastPendingClientsCache = filteredCache;
    return filteredCache;
  }

  const startVersion = dismissMutationVersion;

  pendingClientsInFlight = (async () => {
    // Retry any pending server-side dismissals before fetching so ghost records are removed
    if (canAttemptCloudApi() && getPendingDismissSyncIds().length > 0) {
      await flushPendingDismissSync(userId);
    }

    const combinedMap = new Map<string, any>();
    const initialDismissedSet = collectDismissedSet();

    // 1. Check local pending clients first
    try {
      const localList: any[] = JSON.parse(localStorage.getItem(LOCAL_PENDING_CLIENTS_KEY) || '[]');
      localList.forEach((item) => {
        if (item && item.id && !isRemoteItemDismissed(item, initialDismissedSet)) {
          combinedMap.set(item.id, item);
        }
      });
    } catch {}

    // 2. Supabase public_clients table (no-op when using Cloudflare D1)
    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase
          .from('public_clients')
          .select('*')
          .order('created_at', { ascending: false });

        if (!error && Array.isArray(data)) {
          data.forEach((item) => {
            if (item && item.id && !isRemoteItemDismissed(item, initialDismissedSet) && !combinedMap.has(item.id)) {
              combinedMap.set(item.id, item);
            }
          });
        }
      } catch {}

      try {
        const { data: tokenData, error: tokenErr } = await supabase
          .from('public_tokens')
          .select('*')
          .eq('used', true);

        if (!tokenErr && Array.isArray(tokenData)) {
          tokenData.forEach((t) => {
            if (t.client_data && !isRemoteItemDismissed({ token: t.token }, initialDismissedSet)) {
              const clientItem = typeof t.client_data === 'string' ? JSON.parse(t.client_data) : t.client_data;
              if (clientItem && clientItem.id && !isRemoteItemDismissed(clientItem, initialDismissedSet) && !combinedMap.has(clientItem.id)) {
                combinedMap.set(clientItem.id, {
                  ...clientItem,
                  token_cadastro: clientItem.token_cadastro || t.token,
                });
              }
            }
          });
        }
      } catch {}
    }

    // 3. Try Cloudflare D1 / Express server API (works across APK, EXE, and Web via getCloudApiUrl)
    if (canAttemptCloudApi()) {
      try {
        const endpoint = userId ? `/api/public-clients?userId=${encodeURIComponent(userId)}` : '/api/public-clients';
        const serverUrl = getCloudApiUrl(endpoint);
        const serverList = await safeFetchJson<any[] | null>(serverUrl, undefined, null);
        if (Array.isArray(serverList)) {
          markCloudApiStatus(true);
          const currentDismissedSet = collectDismissedSet();
          const orphanedDismissedIds: string[] = [];

          serverList.forEach((item) => {
            if (!item || !item.id) return;
            if (isRemoteItemDismissed(item, currentDismissedSet)) {
              orphanedDismissedIds.push(item.id);
              if (item.token_cadastro) orphanedDismissedIds.push(item.token_cadastro);
              if (item.token) orphanedDismissedIds.push(item.token);
              return;
            }
            if (!combinedMap.has(item.id)) {
              combinedMap.set(item.id, item);
            }
          });

          // If the server still held any previously dismissed items, purge them permanently in background
          if (orphanedDismissedIds.length > 0) {
            flushPendingDismissSync(userId, orphanedDismissedIds).catch(() => {});
          }
        } else {
          markCloudApiStatus(false);
        }
      } catch {
        markCloudApiStatus(false);
      }
    }

    // Re-filter against the latest dismissed set in case a dismissal happened while network fetch was in-flight
    const latestDismissedSet = collectDismissedSet();
    const result = Array.from(combinedMap.values()).filter(
      (item) => !isRemoteItemDismissed(item, latestDismissedSet)
    );

    if (dismissMutationVersion === startVersion) {
      lastPendingClientsCache = result;
      lastPendingClientsTs = Date.now();
    } else {
      lastPendingClientsCache = result;
      lastPendingClientsTs = 0;
    }

    return result;
  })().finally(() => {
    pendingClientsInFlight = null;
  });

  return pendingClientsInFlight;
}

/**
 * Dismisses / marks remote client registrations as synchronized or rejected.
 * Synchronously updates in-memory + localStorage caches, cleans server backend,
 * and guarantees the item disappears immediately and never pops back.
 */
export async function dismissPendingRemoteClients(
  userId: string,
  clientIds: string[],
  tokens?: string[]
): Promise<void> {
  const allIdsToDismiss: string[] = [];

  if (Array.isArray(clientIds)) {
    clientIds.forEach((id) => {
      if (id && typeof id === 'string' && id.trim()) allIdsToDismiss.push(id.trim());
    });
  }
  if (Array.isArray(tokens)) {
    tokens.forEach((tok) => {
      if (tok && typeof tok === 'string' && tok.trim()) allIdsToDismiss.push(tok.trim());
    });
  }

  const uniqueIds = Array.from(new Set(allIdsToDismiss));
  if (!uniqueIds.length) return;

  // 1. Immediately update in-memory set, version counter, and cache BEFORE any async call
  dismissMutationVersion++;
  uniqueIds.forEach((id) => dismissedMemorySet.add(id));
  recordDismissedClientIds(uniqueIds);

  const currentDismissedSet = collectDismissedSet();
  lastPendingClientsCache = lastPendingClientsCache.filter(
    (item) => !isRemoteItemDismissed(item, currentDismissedSet)
  );
  lastPendingClientsTs = 0;

  // 2. Remove from local storage pending list
  try {
    const localList: any[] = JSON.parse(localStorage.getItem(LOCAL_PENDING_CLIENTS_KEY) || '[]');
    const filtered = localList.filter((item) => !isRemoteItemDismissed(item, currentDismissedSet));
    localStorage.setItem(LOCAL_PENDING_CLIENTS_KEY, JSON.stringify(filtered));
  } catch {}

  // 3. Remove/clean from local storage stored tokens
  try {
    const localTokens = getStoredTokens();
    let tokensChanged = false;
    for (const id of uniqueIds) {
      if (localTokens[id]) {
        delete localTokens[id];
        tokensChanged = true;
      }
      for (const tKey of Object.keys(localTokens)) {
        const item = localTokens[tKey];
        if (item?.clientData?.id === id || item?.client_data?.id === id || tKey === id) {
          delete localTokens[tKey];
          tokensChanged = true;
        }
      }
    }
    if (tokensChanged) {
      saveStoredTokens(localTokens);
    }
  } catch {}

  // 4. Broadcast event immediately so every open UI view removes it without delay
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('remote_client_dismissed', {
          detail: { clientIds: uniqueIds },
        })
      );
    } catch {}
  }

  // 5. Remove from Supabase if configured (no-op on Cloudflare D1)
  if (isSupabaseConfigured()) {
    try {
      for (const id of uniqueIds) {
        await supabase.from('public_clients').delete().eq('id', id);
        await supabase.from('public_clients').delete().eq('token_cadastro', id);
        await supabase.from('public_tokens').update({ client_data: null }).eq('token', id);
        await supabase.from('public_tokens').delete().eq('token', id);
      }
    } catch (e) {
      console.warn('Notice removing from Supabase public_clients / tokens:', e);
    }
  }

  // 6. Notify Cloudflare D1 / Express backend (persisting retry queue on failure)
  await flushPendingDismissSync(userId, uniqueIds);

  // Re-prune cache after server call in case anything overlapped
  lastPendingClientsCache = lastPendingClientsCache.filter(
    (item) => !isRemoteItemDismissed(item, collectDismissedSet())
  );
  lastPendingClientsTs = 0;
}
