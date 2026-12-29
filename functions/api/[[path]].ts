// Cloudflare Pages Function — Unified Backend API for GODSHOP Pro
// Bound to Cloudflare D1 SQLite database via binding `DB` (godshop-db)

interface D1PreparedStatement {
  bind(...values: any[]): D1PreparedStatement;
  first<T = any>(colName?: string): Promise<T | null>;
  all<T = any>(): Promise<{ results: T[]; success: boolean; error?: string }>;
  run(): Promise<{ success: boolean; error?: string; meta?: any }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  exec(query: string): Promise<any>;
  batch<T = any>(statements: D1PreparedStatement[]): Promise<any[]>;
}

interface Env {
  DB?: D1Database;
  APP_URL?: string;
}

type PagesContext = {
  request: Request;
  env: Env;
  params: { path?: string | string[] };
};

const ALL_CLOUD_TABLES = [
  'suppliers', 'clients', 'iphones', 'consoles', 'prices', 'sales',
  'purchases', 'products', 'product_units', 'fiscal_documents', 'fiscal_configs',
  'gifts', 'gift_purchases', 'gift_dispatches', 'accessory_sales', 'product_photos', 'users',
  'notes', 'note_checklist_items', 'note_audio', 'warranty_history',
  'collection_history', 'collection_snapshots'
];

let schemaBootstrapped = false;

async function ensureD1Schema(db: D1Database) {
  if (schemaBootstrapped) return;
  const statements = [
    `CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT DEFAULT '',
      role TEXT DEFAULT 'admin',
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS auth_sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS cloud_records (
      table_name TEXT NOT NULL,
      id TEXT NOT NULL,
      user_id TEXT DEFAULT '',
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (table_name, id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cloud_records_table ON cloud_records(table_name, deleted)`,
    `CREATE INDEX IF NOT EXISTS idx_cloud_records_table_id_deleted ON cloud_records(table_name, id, deleted)`,
    `CREATE TABLE IF NOT EXISTS store_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public_sales (
      id TEXT PRIMARY KEY,
      sale_data TEXT NOT NULL,
      signature_data TEXT,
      signed_at TEXT,
      signed_ip TEXT,
      client_name TEXT,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      used_at TEXT,
      expires_at TEXT NOT NULL,
      client_data TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public_clients (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_cadastro TEXT,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS pairing_tokens (
      code TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`
  ];
  for (const sql of statements) {
    await db.prepare(sql).run();
  }
  schemaBootstrapped = true;
}

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Origin, X-Requested-With, Content-Type, Accept, Authorization',
  };
}

function jsonResponse(request: Request, data: any, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request),
      ...extraHeaders,
    },
  });
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateRandomHex(bytes = 16): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return toHex(arr.buffer);
}

async function hashPassword(password: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(saltHex),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return toHex(derived);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function extractSessionToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const t = authHeader.slice(7).trim();
    if (t) return t;
  }
  const cookieHeader = request.headers.get('Cookie') || '';
  const match = cookieHeader.match(/(?:^|;\s*)godshop_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function buildSessionCookie(token: string, maxAgeSeconds = 60 * 60 * 24 * 30): string {
  return `godshop_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

function clearSessionCookie(): string {
  return `godshop_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

async function safeJsonBody(request: Request): Promise<any> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

function parseJsonSafe<T = any>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseTimestampMs(val: unknown): number {
  if (!val) return 0;
  const t = new Date(String(val)).getTime();
  return Number.isFinite(t) ? t : 0;
}

function extractCustomPaymentNum(val: any): number {
  if (val && typeof val === 'object') {
    if (val.paid === false) return 0;
    const n = Number(val.amount);
    return Number.isFinite(n) ? n : 0;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function parseCustomPaymentsObj(raw: unknown): Record<string, number> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, any>)) {
      out[k] = extractCustomPaymentNum(v);
    }
    return out;
  }
  if (typeof raw === 'string') {
    const parsed = parseJsonSafe<Record<string, any>>(raw, {});
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed || {})) {
      out[k] = extractCustomPaymentNum(v);
    }
    return out;
  }
  return {};
}

function mergeCustomPaymentObjects(
  exCust: Record<string, number>,
  inCust: Record<string, number>,
  exTime: number,
  inTime: number
): Record<string, number> {
  const keys = new Set([...Object.keys(exCust), ...Object.keys(inCust)]);
  const merged: Record<string, number> = {};
  const isIncomingNewer = inTime > exTime + 500;
  const isExistingNewer = exTime > inTime + 500;

  for (const key of keys) {
    const hasIn = Object.prototype.hasOwnProperty.call(inCust, key);
    const hasEx = Object.prototype.hasOwnProperty.call(exCust, key);
    const inVal = Number(inCust[key] || 0);
    const exVal = Number(exCust[key] || 0);

    if (isIncomingNewer) {
      merged[key] = hasIn ? inVal : exVal;
    } else if (isExistingNewer) {
      merged[key] = hasEx ? exVal : inVal;
    } else {
      // Same timestamp window: prefer non-zero payment to avoid concurrent data loss
      if (hasIn && inVal > 0) merged[key] = inVal;
      else if (hasEx && exVal > 0) merged[key] = exVal;
      else merged[key] = hasIn ? inVal : exVal;
    }
  }
  return merged;
}

function mergeSalesRecord(existingItem: any, item: any, now: string): any {
  const exTime = parseTimestampMs(existingItem.updated_at || existingItem.created_at);
  const inTime = parseTimestampMs(item.updated_at || item.created_at);
  const isIncomingNewer = inTime > exTime + 500;
  const isExistingNewer = exTime > inTime + 500;

  const merged = inTime >= exTime ? { ...existingItem, ...item } : { ...item, ...existingItem };

  const exPaid = Number(existingItem.installments_paid) || 0;
  const inPaid = Number(item.installments_paid) || 0;
  if (isIncomingNewer && item.installments_paid !== undefined) {
    merged.installments_paid = inPaid;
  } else if (isExistingNewer && existingItem.installments_paid !== undefined) {
    merged.installments_paid = exPaid;
  } else {
    merged.installments_paid = Math.max(exPaid, inPaid);
  }

  const exCust = parseCustomPaymentsObj(existingItem.custom_payments);
  const inCust = parseCustomPaymentsObj(item.custom_payments);
  const mergedCust = mergeCustomPaymentObjects(exCust, inCust, exTime, inTime);
  if (Object.keys(mergedCust).length > 0 || item.custom_payments !== undefined || existingItem.custom_payments !== undefined) {
    merged.custom_payments = JSON.stringify(mergedCust);
  }

  const hasExSig = Boolean(existingItem.signature_data && existingItem.signature_data !== '[truncated]');
  const hasInSig = Boolean(item.signature_data && item.signature_data !== '[truncated]');
  if (hasExSig && !hasInSig) {
    merged.signature_data = existingItem.signature_data;
    merged.signed_at = existingItem.signed_at || item.signed_at;
    merged.signed_ip = existingItem.signed_ip || item.signed_ip;
  } else if (hasInSig) {
    merged.signature_data = item.signature_data;
    merged.signed_at = item.signed_at || existingItem.signed_at;
    merged.signed_ip = item.signed_ip || existingItem.signed_ip;
  } else {
    const snapSig =
      merged.formalization_snapshot?.signatureData ||
      existingItem.formalization_snapshot?.signatureData ||
      item.formalization_snapshot?.signatureData;
    if (typeof snapSig === 'string' && snapSig.length > 10 && snapSig !== '[truncated]') {
      merged.signature_data = snapSig;
      merged.signed_at = merged.signed_at || merged.formalization_snapshot?.signedAt || existingItem.signed_at || item.signed_at;
      merged.signed_ip = merged.signed_ip || merged.formalization_snapshot?.signedIp || existingItem.signed_ip || item.signed_ip;
    }
  }

  if (existingItem.iphone_id && !merged.iphone_id) merged.iphone_id = existingItem.iphone_id;
  if (existingItem.console_id && !merged.console_id) merged.console_id = existingItem.console_id;
  if (existingItem.buy_price && !merged.buy_price) merged.buy_price = existingItem.buy_price;
  if (!merged.first_installment_date && existingItem.first_installment_date) {
    merged.first_installment_date = existingItem.first_installment_date;
  }

  const exFreq = String(existingItem.installment_frequency || '').trim();
  const inFreq = String(item.installment_frequency || '').trim();
  if ((exFreq === 'Semanal' || exFreq === 'Quinzenal') && (!inFreq || (inFreq === 'Mensal' && !isIncomingNewer))) {
    merged.installment_frequency = exFreq;
  }

  const exInst = Math.round(Number(existingItem.installments || 0));
  const inInst = Math.round(Number(item.installments || 0));
  if (exInst > 1 && inInst <= 1 && !isIncomingNewer) {
    merged.installments = exInst;
  }

  merged.updated_at = (inTime >= exTime ? item.updated_at : existingItem.updated_at) || now;
  return merged;
}

function mergePublicSalesRecord(existingItem: any, item: any, now: string): any {
  const exTime = parseTimestampMs(existingItem.updated_at || existingItem.created_at);
  const inTime = parseTimestampMs(item.updated_at || item.created_at);
  const merged = inTime >= exTime ? { ...existingItem, ...item } : { ...item, ...existingItem };

  const resetRequested = Boolean(item.resetActiveSignatureForNewVersion || item.sale_data?.resetActiveSignatureForNewVersion);
  if (!resetRequested) {
    const exSig = existingItem.signature_data && existingItem.signature_data !== '[truncated]'
      ? existingItem.signature_data
      : (existingItem.sale_data?.signatureInfo?.signature_data || existingItem.sale_data?.signature_data);
    const inSig = item.signature_data && item.signature_data !== '[truncated]'
      ? item.signature_data
      : (item.sale_data?.signatureInfo?.signature_data || item.sale_data?.signature_data);

    if (exSig && !inSig) {
      merged.signature_data = exSig;
      merged.signed_at = existingItem.signed_at || item.signed_at;
      merged.signed_ip = existingItem.signed_ip || item.signed_ip;
      merged.client_name = existingItem.client_name || item.client_name;
    }

    if (existingItem.sale_data || item.sale_data) {
      const exSaleData = existingItem.sale_data || {};
      const inSaleData = item.sale_data || {};
      merged.sale_data = {
        ...exSaleData,
        ...inSaleData,
        ...(exSaleData.signatureInfo && !inSaleData.signatureInfo ? { signatureInfo: exSaleData.signatureInfo } : {}),
        ...(exSaleData.signature_data && !inSaleData.signature_data ? { signature_data: exSaleData.signature_data } : {}),
        ...(exSaleData.formalizationSnapshot && !inSaleData.formalizationSnapshot ? { formalizationSnapshot: exSaleData.formalizationSnapshot } : {}),
        ...(Array.isArray(exSaleData.formalizationHistory) && (!Array.isArray(inSaleData.formalizationHistory) || inSaleData.formalizationHistory.length === 0)
          ? { formalizationHistory: exSaleData.formalizationHistory }
          : {}),
      };
    }
  }

  merged.updated_at = (inTime >= exTime ? item.updated_at : existingItem.updated_at) || now;
  return merged;
}

function sanitizeSafeImageDataUrl(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    if (trimmed.length > 5 * 1024 * 1024) return '';
    return trimmed;
  }
  if (/^https?:\/\/[^\s"'<>]+$/i.test(trimmed) && trimmed.length <= 2048) {
    return trimmed;
  }
  return '';
}

async function loadAllCloudDb(db: D1Database) {
  let latestUpdatedAt = '';
  const trackTimestamp = (ts?: string | null) => {
    if (ts && typeof ts === 'string' && ts > latestUpdatedAt) {
      latestUpdatedAt = ts;
    }
  };

  const result: Record<string, any> = {
    deleted_ids: {} as Record<string, string[]>,
    custom_payments: {},
    store_settings: {},
    updated_at: '1970-01-01T00:00:00.000Z',
  };

  for (const table of ALL_CLOUD_TABLES) {
    result[table] = [];
    result.deleted_ids[table] = [];
  }

  const rowsRes = await db
    .prepare(`SELECT table_name, id, data, updated_at, deleted FROM cloud_records`)
    .all<{ table_name: string; id: string; data: string; updated_at: string; deleted: number }>();

  for (const row of rowsRes.results || []) {
    trackTimestamp(row.updated_at);
    if (row.deleted) {
      if (!Array.isArray(result.deleted_ids[row.table_name])) {
        result.deleted_ids[row.table_name] = [];
      }
      result.deleted_ids[row.table_name].push(row.id);
    } else {
      const parsed = parseJsonSafe<any>(row.data, null);
      if (parsed) {
        if (!Array.isArray(result[row.table_name])) {
          result[row.table_name] = [];
        }
        result[row.table_name].push(parsed);
      }
    }
  }

  const settingsRes = await db
    .prepare(`SELECT key, value, updated_at FROM store_settings`)
    .all<{ key: string; value: string; updated_at: string }>();

  for (const row of settingsRes.results || []) {
    trackTimestamp(row.updated_at);
    if (row.key === '__custom_payments__') {
      result.custom_payments = parseJsonSafe(row.value, {});
    } else if (row.key === '__store_settings__') {
      result.store_settings = parseJsonSafe(row.value, {});
    }
  }

  if (latestUpdatedAt) {
    result.updated_at = latestUpdatedAt;
  }

  return result;
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const db = env.DB;

  if (!db) {
    return jsonResponse(
      request,
      {
        error: 'Banco de dados Cloudflare D1 (binding DB) não está configurado.',
        hint: 'Vincule a variável DB ao banco D1 godshop-db em Settings > Functions > D1 database bindings.',
      },
      503
    );
  }

  try {
    await ensureD1Schema(db);

    // --- D1 HEALTH CHECK ---
    if (path === '/api/d1/health' && method === 'GET') {
      await db.prepare('SELECT 1 AS ok').first();
      return jsonResponse(request, {
        ok: true,
        engine: 'cloudflare-d1-sqlite',
        binding: 'DB',
        database: 'godshop-db',
        timestamp: new Date().toISOString(),
      });
    }

    // --- AUTH ENDPOINTS (D1 SQLite) ---
    if (path === '/api/auth/register' && method === 'POST') {
      const body = await safeJsonBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const name = String(body.name || email.split('@')[0] || 'Administrador').trim();

      if (!email || !password) {
        return jsonResponse(request, { error: 'E-mail e senha são obrigatórios.' }, 400);
      }

      const existing = await db
        .prepare(`SELECT id FROM auth_users WHERE email = ?`)
        .bind(email)
        .first();

      if (existing) {
        return jsonResponse(request, { error: 'Este e-mail já está cadastrado.' }, 409);
      }

      const now = new Date().toISOString();
      const userId = `usr_${generateRandomHex(12)}`;
      const salt = generateRandomHex(16);
      const passwordHash = await hashPassword(password, salt);

      await db
        .prepare(
          `INSERT INTO auth_users (id, email, name, role, password_hash, salt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(userId, email, name, 'admin', passwordHash, salt, now, now)
        .run();

      const token = generateRandomHex(32);
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      await db
        .prepare(
          `INSERT INTO auth_sessions (token, user_id, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`
        )
        .bind(token, userId, email, expiresAt, now)
        .run();

      const user = {
        id: userId,
        email,
        name,
        aud: 'authenticated',
        role: 'authenticated',
        created_at: now,
      };

      return jsonResponse(
        request,
        { user, token },
        201,
        { 'Set-Cookie': buildSessionCookie(token) }
      );
    }

    if (path === '/api/auth/login' && method === 'POST') {
      const body = await safeJsonBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) {
        return jsonResponse(request, { error: 'Informe e-mail e senha.' }, 400);
      }

      const existing = await db
        .prepare(`SELECT id, email, name, role, password_hash, salt, created_at FROM auth_users WHERE email = ?`)
        .bind(email)
        .first<{
          id: string;
          email: string;
          name: string;
          role: string;
          password_hash: string;
          salt: string;
          created_at: string;
        }>();

      const now = new Date().toISOString();

      if (!existing) {
        // Check if D1 auth_users table has any registered account yet
        const countRow = await db.prepare(`SELECT COUNT(*) AS cnt FROM auth_users`).first<{ cnt: number }>();
        const totalUsers = Number(countRow?.cnt || 0);

        if (totalUsers === 0) {
          // Brand-new D1 database: automatically provision the first administrator account on first login
          const userId = `usr_${generateRandomHex(12)}`;
          const name = email.split('@')[0] || 'Administrador';
          const salt = generateRandomHex(16);
          const passwordHash = await hashPassword(password, salt);

          await db
            .prepare(
              `INSERT INTO auth_users (id, email, name, role, password_hash, salt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .bind(userId, email, name, 'admin', passwordHash, salt, now, now)
            .run();

          const token = generateRandomHex(32);
          const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
          await db
            .prepare(
              `INSERT INTO auth_sessions (token, user_id, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`
            )
            .bind(token, userId, email, expiresAt, now)
            .run();

          return jsonResponse(
            request,
            {
              user: { id: userId, email, name, aud: 'authenticated', role: 'authenticated', created_at: now },
              token,
              autoProvisioned: true,
            },
            200,
            { 'Set-Cookie': buildSessionCookie(token) }
          );
        }

        return jsonResponse(
          request,
          { error: 'Usuário não encontrado. Use "Novo Cadastro" para registrar esta conta.', code: 'USER_NOT_FOUND' },
          401
        );
      }

      const candidateHash = await hashPassword(password, existing.salt);
      if (!timingSafeEqualStr(candidateHash, existing.password_hash)) {
        return jsonResponse(request, { error: 'E-mail ou senha incorretos.' }, 401);
      }

      const token = generateRandomHex(32);
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      await db
        .prepare(
          `INSERT INTO auth_sessions (token, user_id, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`
        )
        .bind(token, existing.id, existing.email, expiresAt, now)
        .run();

      const user = {
        id: existing.id,
        email: existing.email,
        name: existing.name,
        aud: 'authenticated',
        role: 'authenticated',
        created_at: existing.created_at,
      };

      return jsonResponse(
        request,
        { user, token },
        200,
        { 'Set-Cookie': buildSessionCookie(token) }
      );
    }

    if (path === '/api/auth/session' && method === 'GET') {
      const token = extractSessionToken(request);
      if (!token) {
        return jsonResponse(request, { user: null, session: null }, 200);
      }

      const row = await db
        .prepare(
          `SELECT s.user_id, s.email, s.expires_at, u.name, u.created_at
           FROM auth_sessions s
           LEFT JOIN auth_users u ON u.id = s.user_id
           WHERE s.token = ?`
        )
        .bind(token)
        .first<{ user_id: string; email: string; expires_at: string; name?: string; created_at?: string }>();

      if (!row || new Date(row.expires_at).getTime() < Date.now()) {
        return jsonResponse(request, { user: null, session: null }, 200);
      }

      const user = {
        id: row.user_id,
        email: row.email,
        name: row.name || row.email.split('@')[0],
        aud: 'authenticated',
        role: 'authenticated',
        created_at: row.created_at || new Date().toISOString(),
      };
      return jsonResponse(request, { user, session: { access_token: token, user } }, 200);
    }

    if (path === '/api/auth/logout' && method === 'POST') {
      const token = extractSessionToken(request);
      if (token) {
        await db.prepare(`DELETE FROM auth_sessions WHERE token = ?`).bind(token).run();
      }
      return jsonResponse(request, { success: true }, 200, { 'Set-Cookie': clearSessionCookie() });
    }

    if (path === '/api/auth/update-password' && method === 'POST') {
      const body = await safeJsonBody(request);
      const token = extractSessionToken(request);
      const newPassword = String(body.password || '');
      const emailInput = String(body.email || '').trim().toLowerCase();

      if (!newPassword || newPassword.length < 6) {
        return jsonResponse(request, { error: 'A nova senha deve ter pelo menos 6 caracteres.' }, 400);
      }

      let targetEmail = emailInput;
      if (token) {
        const sess = await db
          .prepare(`SELECT email FROM auth_sessions WHERE token = ?`)
          .bind(token)
          .first<{ email: string }>();
        if (sess?.email) targetEmail = sess.email;
      }

      if (!targetEmail) {
        return jsonResponse(request, { error: 'Sessão não identificada.' }, 401);
      }

      const now = new Date().toISOString();
      const salt = generateRandomHex(16);
      const passwordHash = await hashPassword(newPassword, salt);

      const existing = await db.prepare(`SELECT id FROM auth_users WHERE email = ?`).bind(targetEmail).first();
      if (existing) {
        await db
          .prepare(`UPDATE auth_users SET password_hash = ?, salt = ?, updated_at = ? WHERE email = ?`)
          .bind(passwordHash, salt, now, targetEmail)
          .run();
      } else {
        const userId = `usr_${generateRandomHex(12)}`;
        await db
          .prepare(
            `INSERT INTO auth_users (id, email, name, role, password_hash, salt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(userId, targetEmail, targetEmail.split('@')[0], 'admin', passwordHash, salt, now, now)
          .run();
      }

      return jsonResponse(request, { success: true });
    }

    // --- CLOUD DATABASE SYNC ENDPOINTS (D1 SQLite) ---
    if (path === '/api/cloud-db' && method === 'GET') {
      const data = await loadAllCloudDb(db);
      return jsonResponse(request, { success: true, data });
    }

    if (path === '/api/cloud-db/stats' && method === 'GET') {
      const data = await loadAllCloudDb(db);
      const pubStats = await db
        .prepare(`SELECT COUNT(*) AS cnt, MAX(updated_at) AS max_upd FROM public_sales WHERE signature_data IS NOT NULL OR signed_at IS NOT NULL`)
        .first<{ cnt: number; max_upd: string | null }>()
        .catch(() => null);
      const signedSales = (data.sales || []).filter((s: any) => Boolean(s?.signature_data || s?.signed_at)).length;
      const pubCloudSigned = (data.public_sales || []).filter((p: any) => Boolean(p?.signature_data || p?.signed_at || p?.sale_data?.signature_data || p?.sale_data?.signatureInfo?.signature_data)).length;
      return jsonResponse(request, {
        success: true,
        stats: {
          iphones: (data.iphones || []).length,
          consoles: (data.consoles || []).length,
          clients: (data.clients || []).length,
          suppliers: (data.suppliers || []).length,
          sales: (data.sales || []).length,
          signed_sales: signedSales,
          public_sales_signed: Number(pubStats?.cnt || 0) + pubCloudSigned,
          public_sales_updated_at: String(pubStats?.max_upd || ''),
          prices: (data.prices || []).length,
          purchases: (data.purchases || []).length,
          products: (data.products || []).length,
          product_units: (data.product_units || []).length,
          fiscal_documents: (data.fiscal_documents || []).length,
          gifts: (data.gifts || []).length,
          gift_purchases: (data.gift_purchases || []).length,
          gift_dispatches: (data.gift_dispatches || []).length,
          accessory_sales: (data.accessory_sales || []).length,
          product_photos: (data.product_photos || []).length,
          collection_history: (data.collection_history || []).length,
          collection_snapshots: (data.collection_snapshots || []).length,
          custom_payments: Object.keys(data.custom_payments || {}).length,
          has_settings: Boolean(data.store_settings && Object.keys(data.store_settings).length > 0),
          updated_at: data.updated_at,
        },
      });
    }

    if (path === '/api/cloud-db/push' && method === 'POST') {
      const body = await safeJsonBody(request);
      const incoming = body.data || {};
      const current = await loadAllCloudDb(db);
      const now = new Date().toISOString();
      const batchStmts: D1PreparedStatement[] = [];

      if (incoming.deleted_ids && typeof incoming.deleted_ids === 'object') {
        for (const table of ALL_CLOUD_TABLES) {
          if (Array.isArray(incoming.deleted_ids[table])) {
            const existingSet = new Set<string>(current.deleted_ids[table] || []);
            for (const delId of incoming.deleted_ids[table]) {
              if (delId && !existingSet.has(delId)) {
                existingSet.add(delId);
                batchStmts.push(
                  db
                    .prepare(
                      `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted)
                       VALUES (?, ?, '', '{}', ?, 1)
                       ON CONFLICT(table_name, id) DO UPDATE SET deleted = 1, updated_at = excluded.updated_at`
                    )
                    .bind(table, String(delId), now)
                );
              }
            }
            current.deleted_ids[table] = Array.from(existingSet);
          }
        }
      }

      const mergedSalesMap = new Map<string, any>();
      const existingSalesTimeMap = new Map<string, number>();
      const incomingSalesTimeMap = new Map<string, number>();
      for (const exSale of current.sales || []) {
        if (exSale?.id) {
          existingSalesTimeMap.set(exSale.id, parseTimestampMs(exSale.updated_at || exSale.created_at));
        }
      }
      if (Array.isArray(incoming.sales)) {
        for (const inSale of incoming.sales) {
          if (inSale?.id) {
            incomingSalesTimeMap.set(inSale.id, parseTimestampMs(inSale.updated_at || inSale.created_at));
          }
        }
      }

      for (const table of ALL_CLOUD_TABLES) {
        const deletedSet = new Set<string>(current.deleted_ids[table] || []);
        if (Array.isArray(incoming[table])) {
          const existingMap = new Map<string, any>();
          for (const ex of current[table] || []) {
            if (ex?.id && !deletedSet.has(ex.id)) existingMap.set(ex.id, ex);
          }

          for (const item of incoming[table]) {
            if (!item || !item.id || deletedSet.has(item.id)) continue;
            const existingItem = existingMap.get(item.id);
            let merged: any;
            if (!existingItem) {
              merged = { ...item, updated_at: item.updated_at || item.created_at || now };
            } else if (table === 'sales') {
              merged = mergeSalesRecord(existingItem, item, now);
            } else if (table === 'public_sales') {
              merged = mergePublicSalesRecord(existingItem, item, now);
            } else {
              const exTime = parseTimestampMs(existingItem.updated_at || existingItem.created_at);
              const inTime = parseTimestampMs(item.updated_at || item.created_at);
              merged = inTime >= exTime ? { ...existingItem, ...item } : { ...item, ...existingItem };
              merged.updated_at = (inTime >= exTime ? item.updated_at : existingItem.updated_at) || now;
            }

            existingMap.set(item.id, merged);
            if (table === 'sales') {
              mergedSalesMap.set(item.id, merged);
            }
            batchStmts.push(
              db
                .prepare(
                  `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted)
                   VALUES (?, ?, ?, ?, ?, 0)
                   ON CONFLICT(table_name, id) DO UPDATE SET user_id = excluded.user_id, data = excluded.data, updated_at = excluded.updated_at, deleted = 0`
                )
                .bind(table, String(item.id), String(merged.user_id || ''), JSON.stringify(merged), String(merged.updated_at || now))
            );
          }
        }
      }

      const mergedPayments: Record<string, string> = { ...(current.custom_payments || {}) };
      if (incoming.custom_payments && typeof incoming.custom_payments === 'object') {
        for (const [saleId, rawVal] of Object.entries(incoming.custom_payments)) {
          if (typeof rawVal !== 'string' || !rawVal.trim()) continue;
          const exTime = existingSalesTimeMap.get(saleId) || 0;
          const inTime = incomingSalesTimeMap.get(saleId) || exTime;
          const curObj = parseCustomPaymentsObj(mergedPayments[saleId]);
          const inObj = parseCustomPaymentsObj(rawVal);
          const nextObj = mergeCustomPaymentObjects(curObj, inObj, exTime, inTime);
          mergedPayments[saleId] = JSON.stringify(nextObj);
        }
      }
      // Keep __custom_payments__ aligned with any newer merged sales record
      for (const [saleId, mergedSale] of mergedSalesMap.entries()) {
        if (mergedSale.custom_payments !== undefined) {
          const obj = parseCustomPaymentsObj(mergedSale.custom_payments);
          mergedPayments[saleId] = JSON.stringify(obj);
        }
      }
      if (Object.keys(mergedPayments).length > 0 || (incoming.custom_payments && typeof incoming.custom_payments === 'object')) {
        batchStmts.push(
          db
            .prepare(
              `INSERT INTO store_settings (key, value, updated_at) VALUES ('__custom_payments__', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            )
            .bind(JSON.stringify(mergedPayments), now)
        );
      }

      if (incoming.store_settings && typeof incoming.store_settings === 'object') {
        const mergedSettings = { ...(current.store_settings || {}), ...incoming.store_settings };
        const exClosingsRaw = current.store_settings?.godshop_annual_closings;
        const inClosingsRaw = incoming.store_settings?.godshop_annual_closings;
        if (exClosingsRaw || inClosingsRaw) {
          const exObj = typeof exClosingsRaw === 'string' ? parseJsonSafe<any>(exClosingsRaw, { records: [] }) : (exClosingsRaw || { records: [] });
          const inObj = typeof inClosingsRaw === 'string' ? parseJsonSafe<any>(inClosingsRaw, { records: [] }) : (inClosingsRaw || { records: [] });
          const map = new Map<string, any>();
          for (const rec of [...(Array.isArray(exObj?.records) ? exObj.records : []), ...(Array.isArray(inObj?.records) ? inObj.records : [])]) {
            if (!rec || !rec.id) continue;
            const prev = map.get(rec.id);
            if (!prev) {
              map.set(rec.id, rec);
              continue;
            }
            const prevMs = parseTimestampMs(prev.updatedAt || prev.reopenedAt || prev.closedAt);
            const curMs = parseTimestampMs(rec.updatedAt || rec.reopenedAt || rec.closedAt);
            if (curMs >= prevMs) {
              map.set(rec.id, rec);
            }
          }
          const records = Array.from(map.values()).sort(
            (a, b) => parseTimestampMs(b.closedAt || b.updatedAt) - parseTimestampMs(a.closedAt || a.updatedAt)
          );
          const maxMs = Math.max(
            parseTimestampMs(exObj?.updatedAt),
            parseTimestampMs(inObj?.updatedAt),
            ...records.map((r) => parseTimestampMs(r.updatedAt || r.closedAt))
          );
          mergedSettings.godshop_annual_closings = JSON.stringify({
            records,
            updatedAt: maxMs > 0 ? new Date(maxMs).toISOString() : now,
          });
        }
        batchStmts.push(
          db
            .prepare(
              `INSERT INTO store_settings (key, value, updated_at) VALUES ('__store_settings__', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            )
            .bind(JSON.stringify(mergedSettings), now)
        );
      }

      // Execute in chunks of 50 statements for D1 limits
      for (let i = 0; i < batchStmts.length; i += 50) {
        await db.batch(batchStmts.slice(i, i + 50));
      }

      const updatedData = await loadAllCloudDb(db);
      return jsonResponse(request, { success: true, data: updatedData });
    }

    // Individual table routes: /api/cloud-db/:table and /api/cloud-db/:table/:id
    const cloudMatch = path.match(/^\/api\/cloud-db\/([^/]+)(?:\/([^/]+))?$/);
    if (cloudMatch) {
      const table = decodeURIComponent(cloudMatch[1]);
      const itemId = cloudMatch[2] ? decodeURIComponent(cloudMatch[2]) : null;
      const now = new Date().toISOString();

      if (!itemId && method === 'GET') {
        const rowsRes = await db
          .prepare(`SELECT data FROM cloud_records WHERE table_name = ? AND deleted = 0`)
          .bind(table)
          .all<{ data: string }>();
        const list = (rowsRes.results || []).map((r) => parseJsonSafe(r.data, null)).filter(Boolean);
        return jsonResponse(request, { success: true, data: list });
      }

      if (!itemId && method === 'POST') {
        const item = await safeJsonBody(request);
        if (!item?.id) {
          return jsonResponse(request, { error: 'id é obrigatório' }, 400);
        }
        const existingRow = await db
          .prepare(`SELECT data FROM cloud_records WHERE table_name = ? AND id = ? AND deleted = 0`)
          .bind(table, String(item.id))
          .first<{ data: string }>();
        const existingObj = existingRow ? parseJsonSafe<any>(existingRow.data, null) : null;
        let merged: any;
        if (!existingObj) {
          merged = { ...item, updated_at: item.updated_at || now };
        } else if (table === 'sales') {
          merged = mergeSalesRecord(existingObj, { ...item, updated_at: item.updated_at || now }, now);
        } else if (table === 'public_sales') {
          merged = mergePublicSalesRecord(existingObj, { ...item, updated_at: item.updated_at || now }, now);
        } else {
          const exTime = parseTimestampMs(existingObj.updated_at || existingObj.created_at);
          const inTime = parseTimestampMs(item.updated_at || now);
          merged = inTime >= exTime ? { ...existingObj, ...item } : { ...item, ...existingObj };
          merged.updated_at = (inTime >= exTime ? (item.updated_at || now) : existingObj.updated_at) || now;
        }
        await db
          .prepare(
            `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted)
             VALUES (?, ?, ?, ?, ?, 0)
             ON CONFLICT(table_name, id) DO UPDATE SET user_id = excluded.user_id, data = excluded.data, updated_at = excluded.updated_at, deleted = 0`
          )
          .bind(table, String(item.id), String(merged.user_id || ''), JSON.stringify(merged), String(merged.updated_at || now))
          .run();

        if (table === 'sales' && merged.custom_payments !== undefined) {
          const settingsRow = await db
            .prepare(`SELECT value FROM store_settings WHERE key = '__custom_payments__'`)
            .first<{ value: string }>();
          const currentMap = parseJsonSafe<Record<string, string>>(settingsRow?.value, {});
          currentMap[String(item.id)] = JSON.stringify(parseCustomPaymentsObj(merged.custom_payments));
          await db
            .prepare(
              `INSERT INTO store_settings (key, value, updated_at) VALUES ('__custom_payments__', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            )
            .bind(JSON.stringify(currentMap), now)
            .run();
        }
        return jsonResponse(request, { success: true, data: merged });
      }

      if (itemId && method === 'PUT') {
        const patch = await safeJsonBody(request);
        const existingRow = await db
          .prepare(`SELECT data FROM cloud_records WHERE table_name = ? AND id = ? AND deleted = 0`)
          .bind(table, itemId)
          .first<{ data: string }>();
        const existingObj = existingRow ? parseJsonSafe<any>(existingRow.data, null) : null;
        const stampedPatch = { ...patch, id: itemId, updated_at: patch.updated_at || now };
        const merged = !existingObj
          ? stampedPatch
          : table === 'sales'
          ? mergeSalesRecord(existingObj, stampedPatch, now)
          : table === 'public_sales'
          ? mergePublicSalesRecord(existingObj, stampedPatch, now)
          : { ...existingObj, ...stampedPatch, updated_at: stampedPatch.updated_at };
        await db
          .prepare(
            `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted)
             VALUES (?, ?, ?, ?, ?, 0)
             ON CONFLICT(table_name, id) DO UPDATE SET user_id = excluded.user_id, data = excluded.data, updated_at = excluded.updated_at, deleted = 0`
          )
          .bind(table, itemId, String(merged.user_id || ''), JSON.stringify(merged), String(merged.updated_at || now))
          .run();

        if (table === 'sales' && merged.custom_payments !== undefined) {
          const settingsRow = await db
            .prepare(`SELECT value FROM store_settings WHERE key = '__custom_payments__'`)
            .first<{ value: string }>();
          const currentMap = parseJsonSafe<Record<string, string>>(settingsRow?.value, {});
          currentMap[itemId] = JSON.stringify(parseCustomPaymentsObj(merged.custom_payments));
          await db
            .prepare(
              `INSERT INTO store_settings (key, value, updated_at) VALUES ('__custom_payments__', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            )
            .bind(JSON.stringify(currentMap), now)
            .run();
        }
        return jsonResponse(request, { success: true, data: merged });
      }

      if (itemId && method === 'DELETE') {
        await db
          .prepare(
            `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted)
             VALUES (?, ?, '', '{}', ?, 1)
             ON CONFLICT(table_name, id) DO UPDATE SET deleted = 1, updated_at = excluded.updated_at`
          )
          .bind(table, itemId, now)
          .run();
        return jsonResponse(request, { success: true });
      }
    }

    // --- SYSTEM USERS / SALESPEOPLE API ---
    if (path === '/api/users' && method === 'GET') {
      const rowsRes = await db
        .prepare(`SELECT data FROM cloud_records WHERE table_name = 'users' AND deleted = 0`)
        .all<{ data: string }>();
      const users = (rowsRes.results || []).map((r) => parseJsonSafe(r.data, null)).filter(Boolean);
      return jsonResponse(request, users);
    }

    if (path === '/api/users' && method === 'POST') {
      const body = await safeJsonBody(request);
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      if (!name || !email) {
        return jsonResponse(request, { error: 'Nome e e-mail são obrigatórios' }, 400);
      }
      const rowsRes = await db
        .prepare(`SELECT data FROM cloud_records WHERE table_name = 'users' AND deleted = 0`)
        .all<{ data: string }>();
      const users = (rowsRes.results || []).map((r) => parseJsonSafe(r.data, null)).filter(Boolean);
      if (users.find((u: any) => u.email?.trim().toLowerCase() === email)) {
        return jsonResponse(request, { error: 'Este e-mail já está cadastrado para outro usuário.' }, 400);
      }
      const now = new Date().toISOString();
      const newUser = {
        id: `usr-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
        name,
        email,
        phone: body.phone || '',
        role: body.role || 'Vendedor',
        status: body.status || 'Ativo',
        created_at: now,
        updated_at: now,
      };
      await db
        .prepare(
          `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted) VALUES ('users', ?, '', ?, ?, 0)`
        )
        .bind(newUser.id, JSON.stringify(newUser), now)
        .run();
      return jsonResponse(request, { success: true, user: newUser });
    }

    const userMatch = path.match(/^\/api\/users\/([^/]+)$/);
    if (userMatch) {
      const userId = decodeURIComponent(userMatch[1]);
      if (method === 'PUT') {
        const body = await safeJsonBody(request);
        const row = await db
          .prepare(`SELECT data FROM cloud_records WHERE table_name = 'users' AND id = ? AND deleted = 0`)
          .bind(userId)
          .first<{ data: string }>();
        if (!row) return jsonResponse(request, { error: 'Usuário não encontrado.' }, 404);
        const existing = parseJsonSafe<Record<string, any>>(row.data, {});
        const now = new Date().toISOString();
        const updated = {
          ...existing,
          name: body.name || existing.name,
          email: body.email ? String(body.email).trim().toLowerCase() : existing.email,
          phone: body.phone !== undefined ? body.phone : existing.phone,
          role: body.role || existing.role,
          status: body.status || existing.status,
          updated_at: now,
        };
        await db
          .prepare(`UPDATE cloud_records SET data = ?, updated_at = ? WHERE table_name = 'users' AND id = ?`)
          .bind(JSON.stringify(updated), now, userId)
          .run();
        return jsonResponse(request, { success: true, user: updated });
      }
      if (method === 'DELETE') {
        const now = new Date().toISOString();
        await db
          .prepare(`UPDATE cloud_records SET deleted = 1, updated_at = ? WHERE table_name = 'users' AND id = ?`)
          .bind(now, userId)
          .run();
        return jsonResponse(request, { success: true });
      }
    }

    // --- SETTINGS API ---
    if (path === '/api/settings' && method === 'GET') {
      const userId = url.searchParams.get('userId');
      const row = await db
        .prepare(`SELECT value FROM store_settings WHERE key = '__public_settings__'`)
        .first<{ value: string }>();
      const all = parseJsonSafe(row?.value, {} as Record<string, any>);
      if (userId && all[userId]) return jsonResponse(request, all[userId]);
      const keys = Object.keys(all);
      if (keys.length > 0) return jsonResponse(request, all[keys[0]]);
      return jsonResponse(request, {});
    }

    if (path === '/api/settings' && method === 'POST') {
      const body = await safeJsonBody(request);
      const userId = String(body.userId || 'default');
      const row = await db
        .prepare(`SELECT value FROM store_settings WHERE key = '__public_settings__'`)
        .first<{ value: string }>();
      const all = parseJsonSafe(row?.value, {} as Record<string, any>);
      all[userId] = { ...(all[userId] || {}), ...body, updatedAt: new Date().toISOString() };
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO store_settings (key, value, updated_at) VALUES ('__public_settings__', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(JSON.stringify(all), now)
        .run();
      return jsonResponse(request, { success: true, settings: all[userId] });
    }

    // --- PUBLIC SALES & SIGNATURES ---
    if (path === '/api/public-sales' && method === 'GET') {
      const signedOnly = url.searchParams.get('signed') === '1';
      const byId = new Map<string, any>();
      const rowsRes = await db
        .prepare(
          signedOnly
            ? `SELECT * FROM public_sales WHERE signature_data IS NOT NULL OR signed_at IS NOT NULL`
            : `SELECT * FROM public_sales`
        )
        .all<any>();
      for (const row of rowsRes.results || []) {
        const parsed = parseJsonSafe<Record<string, any>>(row.sale_data, {});
        byId.set(row.id, {
          ...parsed,
          id: row.id,
          signature_data: row.signature_data || parsed.signature_data,
          signed_at: row.signed_at || parsed.signed_at,
          signed_ip: row.signed_ip || parsed.signed_ip,
          client_name: row.client_name || parsed.client_name,
          updated_at: row.updated_at || parsed.updated_at,
        });
      }
      const cloudPubRes = await db
        .prepare(`SELECT id, data, updated_at FROM cloud_records WHERE table_name = 'public_sales' AND deleted = 0`)
        .all<{ id: string; data: string; updated_at: string }>();
      for (const crow of cloudPubRes.results || []) {
        const parsed = parseJsonSafe<Record<string, any>>(crow.data, {});
        const sigData = parsed.signature_data || parsed.sale_data?.signatureInfo?.signature_data || parsed.sale_data?.signature_data;
        const sigAt = parsed.signed_at || parsed.sale_data?.signatureInfo?.signed_at || parsed.sale_data?.signed_at;
        if (signedOnly && !sigData && !sigAt) continue;
        if (!byId.has(crow.id) || (!byId.get(crow.id)?.signature_data && sigData)) {
          byId.set(crow.id, { ...parsed, id: crow.id, signature_data: sigData, signed_at: sigAt, updated_at: crow.updated_at });
        }
      }
      return jsonResponse(request, { success: true, data: Array.from(byId.values()) });
    }

    if (path === '/api/public-sales' && method === 'POST') {
      const body = await safeJsonBody(request);
      const id = body.id;
      if (!id) return jsonResponse(request, { error: 'Missing ID' }, 400);
      const now = new Date().toISOString();
      const existing = await db
        .prepare(`SELECT * FROM public_sales WHERE id = ?`)
        .bind(id)
        .first<any>();
      const existingSaleData = parseJsonSafe<Record<string, any>>(existing?.sale_data, {});
      const resetSig = Boolean(body.resetActiveSignatureForNewVersion);
      const mergedData: Record<string, any> = {
        ...existingSaleData,
        ...body,
        ...(!resetSig && existingSaleData.signatureInfo && !body.signatureInfo ? { signatureInfo: existingSaleData.signatureInfo } : {}),
        ...(!resetSig && existingSaleData.formalizationSnapshot && !body.formalizationSnapshot ? { formalizationSnapshot: existingSaleData.formalizationSnapshot } : {}),
        ...(!resetSig && Array.isArray(existingSaleData.formalizationHistory) && (!Array.isArray(body.formalizationHistory) || body.formalizationHistory.length === 0) ? { formalizationHistory: existingSaleData.formalizationHistory } : {}),
      };
      if (resetSig) {
        delete mergedData.signature_data;
        delete mergedData.signed_at;
        delete mergedData.signed_ip;
        delete mergedData.signatureInfo;
        if (mergedData.sale) {
          delete mergedData.sale.signature_data;
          delete mergedData.sale.signed_at;
          delete mergedData.sale.signed_ip;
        }
      }
      const nextSigData = resetSig ? null : (mergedData.signature_data || existing?.signature_data || null);
      const nextSigAt = resetSig ? null : (mergedData.signed_at || existing?.signed_at || null);
      const nextSigIp = resetSig ? null : (mergedData.signed_ip || existing?.signed_ip || null);
      const nextClientName = resetSig ? (body.client?.name || existing?.client_name || null) : (mergedData.client_name || mergedData.client?.name || existing?.client_name || null);
      await db
        .prepare(
          `INSERT INTO public_sales (id, sale_data, signature_data, signed_at, signed_ip, client_name, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET sale_data = excluded.sale_data, signature_data = excluded.signature_data, signed_at = excluded.signed_at, signed_ip = excluded.signed_ip, client_name = excluded.client_name, updated_at = excluded.updated_at`
        )
        .bind(id, JSON.stringify(mergedData), nextSigData, nextSigAt, nextSigIp, nextClientName, now)
        .run();
      return jsonResponse(request, { success: true, id });
    }

    const pubSaleMatch = path.match(/^\/api\/public-sales\/([^/]+)$/);
    if (pubSaleMatch && method === 'GET') {
      const id = decodeURIComponent(pubSaleMatch[1]);
      const row = await db.prepare(`SELECT * FROM public_sales WHERE id = ?`).bind(id).first<any>();
      if (row) {
        const parsed = parseJsonSafe<Record<string, any>>(row.sale_data, {});
        return jsonResponse(request, {
          ...parsed,
          id: row.id,
          signature_data: row.signature_data || parsed.signature_data,
          signed_at: row.signed_at || parsed.signed_at,
          signed_ip: row.signed_ip || parsed.signed_ip,
          client_name: row.client_name || parsed.client_name,
        });
      }
      // Fallback check cloud_records sales table
      const saleRec = await db
        .prepare(`SELECT data FROM cloud_records WHERE table_name = 'sales' AND id = ? AND deleted = 0`)
        .bind(id)
        .first<{ data: string }>();
      if (saleRec) {
        const sale = parseJsonSafe<Record<string, any> | null>(saleRec.data, null);
        if (sale) {
          return jsonResponse(request, { id, sale, client: { name: sale.client_name || 'Cliente' } });
        }
      }
      return jsonResponse(request, { error: 'Documento não encontrado ou expirado.' }, 404);
    }

    const pubSaleSignMatch = path.match(/^\/api\/public-sales\/([^/]+)\/sign$/);
    if (pubSaleSignMatch && method === 'POST') {
      const id = decodeURIComponent(pubSaleSignMatch[1]);
      const body = await safeJsonBody(request);
      if (!body.signature_data) {
        return jsonResponse(request, { error: 'A assinatura em desenho é obrigatória.' }, 400);
      }
      let row = await db.prepare(`SELECT * FROM public_sales WHERE id = ?`).bind(id).first<any>();
      let data: Record<string, any> = row ? parseJsonSafe<Record<string, any>>(row.sale_data, {}) : {};
      if (!row) {
        const cloudPubRec = await db
          .prepare(`SELECT data FROM cloud_records WHERE table_name = 'public_sales' AND id = ? AND deleted = 0`)
          .bind(id)
          .first<{ data: string }>();
        if (cloudPubRec) {
          const parsedCloudPub = parseJsonSafe<Record<string, any>>(cloudPubRec.data, {});
          data = parsedCloudPub.sale_data ? { ...parsedCloudPub.sale_data, ...parsedCloudPub } : parsedCloudPub;
        } else {
          const fallbackSaleRec = await db
            .prepare(`SELECT data FROM cloud_records WHERE table_name = 'sales' AND id = ? AND deleted = 0`)
            .bind(id)
            .first<{ data: string }>();
          if (!fallbackSaleRec) {
            return jsonResponse(request, { error: 'Documento de garantia não localizado.' }, 404);
          }
          const parsedSale = parseJsonSafe<Record<string, any>>(fallbackSaleRec.data, {});
          data = { id, sale: parsedSale, client: { id: parsedSale.client_id, name: parsedSale.client_name || body.client_name } };
        }
      }
      const cleanIp = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'IP desconhecido';
      const signedAt = body.formalization_snapshot?.signedAt || new Date().toISOString();
      const validPhoto = sanitizeSafeImageDataUrl(body.client_photo || data.client_photo || data.client?.foto_cliente_url);

      data.signature_data = body.signature_data;
      data.signed_at = signedAt;
      data.signed_ip = cleanIp;
      data.client_name = body.client_name || data.client?.name || 'Cliente';
      if (validPhoto) {
        data.client_photo = validPhoto;
        data.client_photo_captured_at = body.client_photo_captured_at || signedAt;
      }
      if (body.witness1_name !== undefined) data.witness1_name = body.witness1_name;
      if (body.witness1_cpf !== undefined) data.witness1_cpf = body.witness1_cpf;
      if (body.witness1_signature !== undefined) data.witness1_signature = body.witness1_signature;
      if (body.witness2_name !== undefined) data.witness2_name = body.witness2_name;
      if (body.witness2_cpf !== undefined) data.witness2_cpf = body.witness2_cpf;
      if (body.witness2_signature !== undefined) data.witness2_signature = body.witness2_signature;
      if (body.formalization_snapshot) data.formalizationSnapshot = body.formalization_snapshot;
      if (body.express_consent) data.expressConsent = body.express_consent;
      if (body.document_version) data.documentVersion = body.document_version;

      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO public_sales (id, sale_data, signature_data, signed_at, signed_ip, client_name, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET sale_data = excluded.sale_data, signature_data = excluded.signature_data, signed_at = excluded.signed_at, signed_ip = excluded.signed_ip, client_name = excluded.client_name, updated_at = excluded.updated_at`
        )
        .bind(id, JSON.stringify(data), data.signature_data, signedAt, cleanIp, data.client_name, now)
        .run();

      // Mirror signed public_sales record into cloud_records so supabase.from("public_sales") also has it immediately
      const cloudPubPayload = {
        id,
        signature_data: data.signature_data,
        signed_at: signedAt,
        signed_ip: cleanIp,
        client_name: data.client_name,
        ...(validPhoto ? { client_photo: validPhoto, client_photo_captured_at: data.client_photo_captured_at } : {}),
        sale_data: { ...data, signatureInfo: { signature_data: data.signature_data, signed_at: signedAt, signed_ip: cleanIp, client_name: data.client_name, client_photo: data.client_photo || null, client_photo_captured_at: data.client_photo_captured_at || null } },
        updated_at: now,
      };
      await db
        .prepare(
          `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted)
           VALUES ('public_sales', ?, '', ?, ?, 0)
           ON CONFLICT(table_name, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, deleted = 0`
        )
        .bind(id, JSON.stringify(cloudPubPayload), now)
        .run();

      // Update sales record (or create/heal from data.sale if missing in cloud_records)
      const saleRec = await db
        .prepare(`SELECT data FROM cloud_records WHERE table_name = 'sales' AND id = ? AND deleted = 0`)
        .bind(id)
        .first<{ data: string }>();
      const baseSaleObj = saleRec ? parseJsonSafe<Record<string, any>>(saleRec.data, {}) : (data.sale && typeof data.sale === 'object' ? data.sale : null);
      if (baseSaleObj) {
        const updatedSale = {
          ...baseSaleObj,
          id,
          signature_data: data.signature_data,
          signed_at: signedAt,
          signed_ip: cleanIp,
          client_name: data.client_name || baseSaleObj.client_name,
          ...(validPhoto ? { client_photo: validPhoto, client_photo_captured_at: data.client_photo_captured_at } : {}),
          ...(data.formalizationSnapshot ? { formalization_snapshot: data.formalizationSnapshot } : {}),
          ...(data.formalizationHistory ? { formalization_history: data.formalizationHistory } : {}),
          ...(data.documentVersion ? { document_version: data.documentVersion } : {}),
          updated_at: now,
        };
        await db
          .prepare(
            `INSERT INTO cloud_records (table_name, id, user_id, data, updated_at, deleted)
             VALUES ('sales', ?, ?, ?, ?, 0)
             ON CONFLICT(table_name, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, deleted = 0`
          )
          .bind(id, String(updatedSale.user_id || ''), JSON.stringify(updatedSale), now)
          .run();
      }

      return jsonResponse(request, { success: true, message: 'Documento assinado digitalmente com sucesso!', data });
    }

    // --- PUBLIC TOKENS & REMOTE CLIENT REGISTRATION ---
    if (path === '/api/tokens/generate' && method === 'POST') {
      const body = await safeJsonBody(request);
      const userId = String(body.userId || 'df9c4051-e407-4fe4-8978-a6b9e6140ed9');
      const token = String(body.token || `link-${Date.now()}-${generateRandomHex(6)}`).trim();
      const now = new Date().toISOString();
      const expiresAt = String(body.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString());
      await db
        .prepare(
          `INSERT INTO public_tokens (token, user_id, used, expires_at, created_at)
           VALUES (?, ?, 0, ?, ?)
           ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, expires_at = excluded.expires_at`
        )
        .bind(token, userId, expiresAt, now)
        .run();
      return jsonResponse(request, { token, userId, used: false, expiresAt, createdAt: now });
    }

    if (path === '/api/tokens/validate' && method === 'GET') {
      const token = (url.searchParams.get('token') || '').trim();
      const ref = (url.searchParams.get('ref') || '').trim();
      if (!token && !ref) {
        return jsonResponse(request, { valid: false, error: 'Token é obrigatório' }, 400);
      }

      if (token) {
        const row = await db.prepare(`SELECT * FROM public_tokens WHERE token = ?`).bind(token).first<any>();
        if (row) {
          if (row.used) {
            return jsonResponse(request, { valid: false, error: 'Este link já foi utilizado para realizar o cadastro.' });
          }
          if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
            return jsonResponse(request, { valid: false, error: 'Este link expirou. Por favor, solicite um novo link à loja.' });
          }
          return jsonResponse(request, { valid: true, userId: row.user_id || ref, expiresAt: row.expires_at });
        }

        // Check if this token was already used to submit a public_client
        const alreadySubmitted = await db
          .prepare(`SELECT id FROM public_clients WHERE token_cadastro = ? LIMIT 1`)
          .bind(token)
          .first<{ id: string }>();
        if (alreadySubmitted) {
          return jsonResponse(request, { valid: false, error: 'Este link já foi utilizado para realizar o cadastro.' });
        }

        // Accept and register offline-generated or pre-issued GODSHOP tokens or ref-backed tokens
        if (token || ref) {
          const now = new Date().toISOString();
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          const fallbackUserId = ref || 'df9c4051-e407-4fe4-8978-a6b9e6140ed9';
          await db
            .prepare(
              `INSERT INTO public_tokens (token, user_id, used, expires_at, created_at)
               VALUES (?, ?, 0, ?, ?)
               ON CONFLICT(token) DO NOTHING`
            )
            .bind(token, fallbackUserId, expiresAt, now)
            .run();
          return jsonResponse(request, { valid: true, userId: fallbackUserId, expiresAt });
        }
      }

      if (ref) {
        return jsonResponse(request, { valid: true, userId: ref });
      }

      return jsonResponse(request, { valid: false, error: 'Este link é inválido.' });
    }

    if (path === '/api/clients/check-duplicate' && method === 'GET') {
      return jsonResponse(request, { duplicateCpf: false, duplicatePhone: false, duplicateEmail: false });
    }

    if (path === '/api/public-clients' && method === 'POST') {
      const body = await safeJsonBody(request);
      const { userId, client, token } = body;
      const effectiveUserId = String(userId || 'df9c4051-e407-4fe4-8978-a6b9e6140ed9');
      if (!client?.name || !client?.phone) {
        return jsonResponse(request, { error: 'Nome e telefone são obrigatórios' }, 400);
      }
      const now = new Date().toISOString();
      if (token) {
        const cleanToken = String(token).trim();
        const tRow = await db.prepare(`SELECT * FROM public_tokens WHERE token = ?`).bind(cleanToken).first<any>();
        if (tRow?.used) {
          return jsonResponse(request, { error: 'Este link já foi utilizado.' }, 400);
        }
        const alreadySubmitted = await db
          .prepare(`SELECT id FROM public_clients WHERE token_cadastro = ? LIMIT 1`)
          .bind(cleanToken)
          .first<{ id: string }>();
        if (alreadySubmitted) {
          return jsonResponse(request, { error: 'Este link já foi utilizado.' }, 400);
        }
        if (tRow) {
          await db.prepare(`UPDATE public_tokens SET used = 1, used_at = ? WHERE token = ?`).bind(now, cleanToken).run();
        } else if (cleanToken.startsWith('link-')) {
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          await db
            .prepare(
              `INSERT INTO public_tokens (token, user_id, used, used_at, expires_at, created_at)
               VALUES (?, ?, 1, ?, ?, ?)
               ON CONFLICT(token) DO UPDATE SET used = 1, used_at = excluded.used_at`
            )
            .bind(cleanToken, effectiveUserId, now, expiresAt, now)
            .run();
        } else {
          return jsonResponse(request, { error: 'Este link é inválido ou já foi utilizado.' }, 400);
        }
      }
      const newClientId = client.id || `remote-${Date.now()}-${generateRandomHex(4)}`;
      const safePhoto = sanitizeSafeImageDataUrl(client.foto_cliente_url);
      const newClient = {
        ...client,
        id: newClientId,
        foto_cliente_url: safePhoto,
        foto_cliente_capturada_em: safePhoto ? (client.foto_cliente_capturada_em || now) : '',
        token_cadastro: token || '',
        token_utilizado: !!token,
        security_user: effectiveUserId,
        created_at: now,
        updated_at: now,
      };
      await db
        .prepare(
          `INSERT INTO public_clients (id, user_id, token_cadastro, data, created_at) VALUES (?, ?, ?, ?, ?)`
        )
        .bind(newClientId, effectiveUserId, token || '', JSON.stringify(newClient), now)
        .run();
      return jsonResponse(request, { success: true, message: 'Cadastro enviado com sucesso!', client: newClient });
    }

    if (path === '/api/public-clients' && method === 'GET') {
      const userId = url.searchParams.get('userId');
      const rows = userId
        ? await db
            .prepare(
              `SELECT data FROM public_clients
               WHERE user_id = ? OR user_id = 'df9c4051-e407-4fe4-8978-a6b9e6140ed9'
               ORDER BY created_at DESC`
            )
            .bind(userId)
            .all<{ data: string }>()
        : await db
            .prepare(`SELECT data FROM public_clients ORDER BY created_at DESC`)
            .all<{ data: string }>();
      let list = (rows.results || []).map((r) => parseJsonSafe(r.data, null)).filter(Boolean);
      if (list.length === 0 && userId) {
        const allRows = await db
          .prepare(`SELECT data FROM public_clients ORDER BY created_at DESC`)
          .all<{ data: string }>();
        list = (allRows.results || []).map((r) => parseJsonSafe(r.data, null)).filter(Boolean);
      }
      return jsonResponse(request, list);
    }

    if (path === '/api/public-clients/sync-done' && method === 'POST') {
      const body = await safeJsonBody(request);
      const clientIds: string[] = Array.isArray(body.clientIds) ? body.clientIds : [];
      for (const rawCid of clientIds) {
        const cid = String(rawCid || '').trim();
        if (!cid) continue;
        await db.prepare(`DELETE FROM public_clients WHERE id = ? OR token_cadastro = ?`).bind(cid, cid).run();
        await db.prepare(`UPDATE public_tokens SET used = 1, client_data = NULL WHERE token = ?`).bind(cid).run();
      }
      return jsonResponse(request, { success: true });
    }

    // --- DEVICE PAIRING ---
    if (path === '/api/pair/generate' && method === 'POST') {
      const body = await safeJsonBody(request);
      const code = Math.floor(100000 + Math.random() * 900000).toString();
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const record = {
        code,
        serverUrl: body.serverUrl || url.origin,
        deviceName: body.deviceName || 'Dispositivo Principal',
        expiresAt,
        createdAt: now,
      };
      await db
        .prepare(
          `INSERT INTO pairing_tokens (code, data, expires_at, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(code) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at`
        )
        .bind(code, JSON.stringify(record), expiresAt, now)
        .run();
      return jsonResponse(request, { success: true, code });
    }

    if (path === '/api/pair/consume' && method === 'GET') {
      const code = url.searchParams.get('code') || '';
      const row = await db.prepare(`SELECT data FROM pairing_tokens WHERE code = ?`).bind(code).first<{ data: string }>();
      const parsed = parseJsonSafe(row?.data, null);
      if (parsed) {
        return jsonResponse(request, { success: true, ...parsed });
      }
      if (/^\d{6}$/.test(code)) {
        return jsonResponse(request, {
          success: true,
          code,
          serverUrl: url.origin,
          deviceName: 'Dispositivo Principal',
        });
      }
      return jsonResponse(request, { error: 'Código de pareamento inválido ou expirado.' }, 404);
    }

    if (path === '/api/pair/clear' && method === 'POST') {
      await db.prepare(`DELETE FROM pairing_tokens`).run();
      return jsonResponse(request, { success: true, message: 'Todos os dispositivos foram desvinculados.' });
    }

    if (path === '/api/app-url' && method === 'GET') {
      return jsonResponse(request, { url: env.APP_URL || url.origin });
    }

    return jsonResponse(request, { error: 'Endpoint não encontrado.' }, 404);
  } catch (err: any) {
    return jsonResponse(
      request,
      { error: err?.message || 'Erro interno no Cloudflare Worker D1.' },
      500
    );
  }
}
