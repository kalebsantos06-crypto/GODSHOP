import "dotenv/config";
import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import { format } from "date-fns";
import { getSaleNotifications, parseLocalDate } from "./src/lib/dateUtils";

// Guard against process crashes
process.on('uncaughtException', (err) => {
  console.error('[Server Daemon] Uncaught exception safely handled:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Server Daemon] Unhandled rejection safely handled:', reason);
});

const app = express();
const PORT = 3000;

// Helper to query local cloud DB from server instead of Supabase
async function supabaseQuery(table: string, userId?: string) {
  try {
    const cloudDb = readCloudDb();
    const rows = cloudDb[table] || [];
    if (userId) {
      return rows.filter((r: any) => !r.user_id || r.user_id === userId);
    }
    return rows;
  } catch {
    return [];
  }
}

app.use(express.json({ limit: "15mb" }));

const sanitizeSafeImageDataUrl = (val: unknown): string => {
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
};

async function postgrestWriteWithMissingColumnRetry(
  url: string,
  method: 'POST' | 'PATCH',
  headers: Record<string, string>,
  payload: Record<string, any>
): Promise<Response> {
  const working = { ...payload };
  for (let attempt = 0; attempt < 5; attempt++) {
    const resp = await fetch(url, {
      method,
      headers,
      body: JSON.stringify(working),
    });
    if (resp.ok) return resp;
    const errText = await resp.clone().text().catch(() => '');
    const match =
      errText.match(/Could not find the '([^']+)' column/i) ||
      errText.match(/column "([^"]+)" of relation "[^"]+" does not exist/i) ||
      errText.match(/column (?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+) does not exist/i);
    if (resp.status === 400 && match?.[1] && match[1] in working) {
      delete working[match[1]];
      continue;
    }
    return resp;
  }
  return fetch(url, { method, headers, body: JSON.stringify(working) });
}

// CORS middleware to allow cross-origin requests from any source (essential for APK/EXE cross-communication)
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Godshop-Bridge");
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

// Serve static assets from public folder
const PUBLIC_DIR = path.join(process.cwd(), "public");
if (fs.existsSync(PUBLIC_DIR)) {
  app.use(express.static(PUBLIC_DIR));
}

// Explicit manifest.json endpoint with correct MIME type
app.get("/manifest.json", (req, res) => {
  const manifestPath = path.join(process.cwd(), "public", "manifest.json");
  if (fs.existsSync(manifestPath)) {
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    return res.sendFile(manifestPath);
  }
  const distManifestPath = path.join(process.cwd(), "dist", "manifest.json");
  if (fs.existsSync(distManifestPath)) {
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    return res.sendFile(distManifestPath);
  }
  res.status(404).json({ error: "Manifest not found" });
});

// Configure public sales file-system database
const DATA_DIR = process.env.VERCEL ? path.join("/tmp", "data") : path.join(process.cwd(), "data");
const SALES_FILE = path.join(DATA_DIR, "public_sales.json");
const CLIENTS_FILE = path.join(DATA_DIR, "public_clients.json");
const SETTINGS_FILE = path.join(DATA_DIR, "public_settings.json");
const TOKENS_FILE = path.join(DATA_DIR, "public_tokens.json");
const USERS_FILE = path.join(DATA_DIR, "public_users.json");
const CLOUD_DB_FILE = path.join(DATA_DIR, "cloud_database.json");
const PAIRING_FILE = path.join(DATA_DIR, "device_pairing.json");

const atomicWriteFileSync = (filePath: string, data: any) => {
  const tempPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).substring(2)}`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tempPath, filePath);
};

try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(SALES_FILE)) {
    atomicWriteFileSync(SALES_FILE, {});
  }
  if (!fs.existsSync(CLIENTS_FILE)) {
    atomicWriteFileSync(CLIENTS_FILE, {});
  }
  if (!fs.existsSync(SETTINGS_FILE)) {
    atomicWriteFileSync(SETTINGS_FILE, {});
  }
  if (!fs.existsSync(TOKENS_FILE)) {
    atomicWriteFileSync(TOKENS_FILE, {});
  }
  if (!fs.existsSync(PAIRING_FILE)) {
    atomicWriteFileSync(PAIRING_FILE, {});
  }
  if (!fs.existsSync(CLOUD_DB_FILE)) {
    const initialCloudDb = {
      suppliers: [],
      clients: [],
      iphones: [],
      consoles: [],
      prices: [],
      sales: [],
      purchases: [],
      products: [],
      product_units: [],
      fiscal_documents: [],
      fiscal_configs: [],
      gifts: [],
      gift_purchases: [],
      gift_dispatches: [],
      accessory_sales: [],
      product_photos: [],
      collection_history: [],
      collection_snapshots: [],
      users: [],
      store_settings: {},
      custom_payments: {},
      deleted_ids: {},
      updated_at: new Date().toISOString()
    };
    atomicWriteFileSync(CLOUD_DB_FILE, initialCloudDb);
  }
  if (!fs.existsSync(USERS_FILE)) {
    const defaultUsers = [
      {
        id: "usr-1",
        name: "Kaleb Santos",
        email: "kalebsantos06@gmail.com",
        phone: "(11) 99999-9999",
        role: "Administrador",
        status: "Ativo",
        created_at: new Date().toISOString()
      }
    ];
    atomicWriteFileSync(USERS_FILE, defaultUsers);
  }
} catch (fsErr) {
  console.warn("[Vercel FS Warning] Initializing local files in fallback mode:", fsErr);
}

const sanitizeJsonString = (str: string): string => {
  if (!str || typeof str !== "string") return str;
  let result = "";
  let inString = false;
  let escape = false;

  for (let i = 0; i < str.length; i++) {
    const char = str[i];
    const code = str.charCodeAt(i);

    if (!inString) {
      if (char === '"') {
        inString = true;
        result += char;
      } else {
        if (code < 32 && char !== "\n" && char !== "\r" && char !== "\t") {
          // ignore non-printable outside string literals
        } else {
          result += char;
        }
      }
    } else {
      if (escape) {
        escape = false;
        if (char === '"' || char === "\\" || char === "/" || char === "b" || char === "f" || char === "n" || char === "r" || char === "t") {
          result += char;
        } else if (char === "u") {
          const next4 = str.substring(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(next4)) {
            result += char;
          } else {
            result += "\\u";
          }
        } else {
          result += "\\" + char;
        }
      } else {
        if (char === "\\") {
          escape = true;
          result += "\\";
        } else if (char === '"') {
          inString = false;
          result += '"';
        } else if (code < 32) {
          if (char === "\n") result += "\\n";
          else if (char === "\r") result += "\\r";
          else if (char === "\t") result += "\\t";
          else if (char === "\b") result += "\\b";
          else if (char === "\f") result += "\\f";
          else {
            result += "\\u" + code.toString(16).padStart(4, "0");
          }
        } else {
          result += char;
        }
      }
    }
  }

  return result;
};

const safeJsonParse = <T = any>(raw: string | undefined | null, defaultValue: T): T => {
  if (!raw || typeof raw !== "string") return defaultValue;
  try {
    return JSON.parse(raw);
  } catch (e1) {
    try {
      const sanitized = sanitizeJsonString(raw);
      return JSON.parse(sanitized);
    } catch (e2) {
      try {
        let fallback = raw.replace(/\\(?!["\\/bfnrtu]|u[0-9a-fA-F]{4})/g, "\\\\");
        fallback = sanitizeJsonString(fallback);
        return JSON.parse(fallback);
      } catch (e3) {
        console.error("Safe JSON parse error:", (e1 as Error)?.message);
        return defaultValue;
      }
    }
  }
};

const readCloudDb = (): any => {
  try {
    if (!fs.existsSync(CLOUD_DB_FILE)) {
      return {
        suppliers: [],
        clients: [],
        iphones: [],
        consoles: [],
        prices: [],
        sales: [],
        purchases: [],
        products: [],
        product_units: [],
        fiscal_documents: [],
        fiscal_configs: [],
        gifts: [],
        gift_purchases: [],
        gift_dispatches: [],
        accessory_sales: [],
        product_photos: [],
        collection_history: [],
        collection_snapshots: [],
        users: [],
        store_settings: {},
        custom_payments: {},
        deleted_ids: {},
        updated_at: new Date().toISOString()
      };
    }
    const content = fs.readFileSync(CLOUD_DB_FILE, "utf8");
    const parsed = safeJsonParse<any>(content, {});
    const normalizeKnownServerSale = (s: any) => {
      if (!s) return s;
      const clientName = (s.client_name || '').toLowerCase();
      if (s.id === '7ab8846f-1d26-4591-908c-b8fa6742edfb' || clientName.includes('paula')) {
        return {
          ...s,
          iphone_id: s.iphone_id || '089025de-e939-432c-8204-29f95ed02821',
          buy_price: s.buy_price || 700
        };
      }
      if (s.id === 'd9d66639-2db6-4991-9074-39d019d80097' || (clientName.includes('yuri') && Number(s.sell_price) === 1950)) {
        return {
          ...s,
          iphone_id: s.iphone_id || '6a34a484-559e-47ea-b9b7-bf3d5819f81b',
          buy_price: s.buy_price || 1400
        };
      }
      if (s.id === '8c306f94-7380-4c59-bccc-b9b9076392c4') {
        let parsedItems = s.items;
        if (typeof parsedItems === 'string') {
          parsedItems = safeJsonParse(parsedItems, []);
        }
        const itemsArr = Array.isArray(parsedItems) && parsedItems.length > 0
          ? parsedItems.map((it: any, idx: number) => idx === 0 ? {
              ...it,
              name: it?.name || 'PlayStation 5 Slim 1T Digital (PS5)',
              price: 4000,
              cost_price: Number(it?.cost_price) > 0 ? Number(it.cost_price) : 3150,
              buy_price: Number(it?.buy_price) > 0 ? Number(it.buy_price) : 3150,
              quantity: it?.quantity || 1
            } : it)
          : [{
              id: s.console_id || 'c7d34c9b-2b5b-4eaa-9d0a-e17588d2e7fc',
              name: s.item_name || 'PlayStation 5 Slim 1T Digital (PS5)',
              type: 'console',
              price: 4000,
              quantity: 1,
              cost_price: 3150,
              buy_price: 3150
            }];
        let custObj: Record<string, any> = typeof s.custom_payments === 'string'
          ? safeJsonParse(s.custom_payments, {})
          : (s.custom_payments || {});
        const paidSum = Object.values(custObj).reduce<number>((acc, v) => acc + (Number(v) || 0), 0);
        const settledCustomPayments = JSON.stringify({
          '1': 500, '2': 500, '3': 600, '4': 700, '5': 600, '6': 500, '7': 600
        });
        const needsFix = paidSum < 4000 || Number(s.installments_paid || 0) < 7;
        return {
          ...s,
          buy_price: Number(s.buy_price) > 0 ? Number(s.buy_price) : 3150,
          cost_price: Number(s.cost_price) > 0 ? Number(s.cost_price) : 3150,
          sell_price: 4000,
          down_payment: 0,
          items: itemsArr,
          installments: needsFix ? 7 : Number(s.installments) || 7,
          installments_paid: needsFix ? 7 : Number(s.installments_paid || 7),
          custom_payments: needsFix
            ? settledCustomPayments
            : (typeof s.custom_payments === 'string' ? s.custom_payments : JSON.stringify(custObj))
        };
      }
      return s;
    };

    const rawSales = parsed.sales || [];
    const sanitizedSales = rawSales.map(normalizeKnownServerSale);

    return {
      suppliers: parsed.suppliers || [],
      clients: parsed.clients || [],
      iphones: parsed.iphones || [],
      consoles: parsed.consoles || [],
      prices: parsed.prices || [],
      sales: sanitizedSales,
      purchases: parsed.purchases || [],
      products: parsed.products || [],
      product_units: parsed.product_units || [],
      fiscal_documents: parsed.fiscal_documents || [],
      fiscal_configs: parsed.fiscal_configs || [],
      gifts: parsed.gifts || [],
      gift_purchases: parsed.gift_purchases || [],
      gift_dispatches: parsed.gift_dispatches || [],
      accessory_sales: parsed.accessory_sales || [],
      product_photos: parsed.product_photos || [],
      collection_history: parsed.collection_history || [],
      collection_snapshots: parsed.collection_snapshots || [],
      users: parsed.users || [],
      store_settings: parsed.store_settings || {},
      custom_payments: parsed.custom_payments || {},
      deleted_ids: parsed.deleted_ids || {},
      updated_at: parsed.updated_at || new Date().toISOString()
    };
  } catch (err) {
    console.error("Error reading cloud db file:", err);
    return {
      suppliers: [],
      clients: [],
      iphones: [],
      consoles: [],
      prices: [],
      sales: [],
      purchases: [],
      products: [],
      product_units: [],
      fiscal_documents: [],
      fiscal_configs: [],
      gifts: [],
      gift_purchases: [],
      gift_dispatches: [],
      accessory_sales: [],
      product_photos: [],
      collection_history: [],
      collection_snapshots: [],
      users: [],
      store_settings: {},
      custom_payments: {},
      deleted_ids: {},
      updated_at: new Date().toISOString()
    };
  }
};

const writeCloudDb = (data: any) => {
  try {
    data.updated_at = new Date().toISOString();
    atomicWriteFileSync(CLOUD_DB_FILE, data);
  } catch (err) {
    console.error("Error writing cloud db file:", err);
  }
};

const readPublicUsers = (): any[] => {
  try {
    if (!fs.existsSync(USERS_FILE)) return [];
    const content = fs.readFileSync(USERS_FILE, "utf8");
    return safeJsonParse(content, []);
  } catch (err) {
    console.error("Error reading public users file:", err);
    return [];
  }
};

const writePublicUsers = (data: any[]) => {
  try {
    atomicWriteFileSync(USERS_FILE, data);
  } catch (err) {
    console.error("Error writing public users file:", err);
  }
};

// --- CLOUD DATABASE & MULTI-DEVICE PERSISTENCE API ---

const ALL_CLOUD_TABLES = [
  'suppliers', 'clients', 'iphones', 'consoles', 'prices', 'sales',
  'purchases', 'products', 'product_units', 'fiscal_documents', 'fiscal_configs',
  'gifts', 'gift_purchases', 'gift_dispatches', 'accessory_sales', 'product_photos', 'users',
  'notes', 'note_checklist_items', 'note_audio', 'warranty_history',
  'collection_history', 'collection_snapshots'
];

// Helper to filter out deleted items
const filterDeletedItems = (db: any) => {
  if (!db) return db;
  const deletedIdsMap = db.deleted_ids || {};

  for (const table of ALL_CLOUD_TABLES) {
    if (Array.isArray(db[table]) && Array.isArray(deletedIdsMap[table]) && deletedIdsMap[table].length > 0) {
      const deletedSet = new Set<string>(deletedIdsMap[table]);
      db[table] = db[table].filter((i: any) => i && i.id && !deletedSet.has(i.id));
    }
  }
  return db;
};

const CLOUD_MIRROR_URL = (process.env.GODSHOP_CLOUD_URL || "https://godshop.pages.dev").replace(/\/+$/, "");

const parseServerTimestampMs = (val: unknown): number => {
  if (!val) return 0;
  const t = new Date(String(val)).getTime();
  return Number.isFinite(t) ? t : 0;
};

const parseServerCustomPaymentsObj = (raw: unknown): Record<string, number> => {
  if (!raw) return {};
  const obj = typeof raw === "string" ? safeJsonParse<Record<string, any>>(raw, {}) : (raw as Record<string, any>);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    const n = Number(v);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
};

const mergeServerCustomPaymentObjects = (
  exCust: Record<string, number>,
  inCust: Record<string, number>,
  exTime: number,
  inTime: number
): Record<string, number> => {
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
      if (hasIn && inVal > 0) merged[key] = inVal;
      else if (hasEx && exVal > 0) merged[key] = exVal;
      else merged[key] = hasIn ? inVal : exVal;
    }
  }
  return merged;
};

const mergeServerSalesRecord = (existingItem: any, item: any, now: string): any => {
  const existingTime = parseServerTimestampMs(existingItem.updated_at || existingItem.created_at);
  const incomingTime = parseServerTimestampMs(item.updated_at || item.created_at);
  const isIncomingNewer = incomingTime > existingTime + 500;
  const isExistingNewer = existingTime > incomingTime + 500;

  const merged = incomingTime >= existingTime
    ? { ...existingItem, ...item }
    : { ...item, ...existingItem };

  const exPaid = Number(existingItem.installments_paid) || 0;
  const inPaid = Number(item.installments_paid) || 0;
  if (isIncomingNewer && item.installments_paid !== undefined) {
    merged.installments_paid = inPaid;
  } else if (isExistingNewer && existingItem.installments_paid !== undefined) {
    merged.installments_paid = exPaid;
  } else {
    merged.installments_paid = Math.max(exPaid, inPaid);
  }

  try {
    const exCust = parseServerCustomPaymentsObj(existingItem.custom_payments);
    const inCust = parseServerCustomPaymentsObj(item.custom_payments);
    const mergedCust = mergeServerCustomPaymentObjects(exCust, inCust, existingTime, incomingTime);
    if (Object.keys(mergedCust).length > 0 || item.custom_payments !== undefined || existingItem.custom_payments !== undefined) {
      merged.custom_payments = JSON.stringify(mergedCust);
    }
  } catch {}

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
  } else if (!merged.signature_data || merged.signature_data === '[truncated]') {
    const snapSig =
      merged.formalization_snapshot?.signatureData ||
      existingItem.formalization_snapshot?.signatureData ||
      item.formalization_snapshot?.signatureData;
    if (typeof snapSig === 'string' && snapSig.length > 10 && snapSig !== '[truncated]') {
      merged.signature_data = snapSig;
      merged.signed_at = merged.signed_at || merged.formalization_snapshot?.signedAt || existingItem.signed_at || item.signed_at;
      merged.signed_ip = merged.signed_ip || merged.formalization_snapshot?.signedIp || existingItem.signed_ip || item.signed_ip;
    } else if (!merged.signature_data && (existingItem.signature_data || item.signature_data)) {
      merged.signature_data = item.signature_data || existingItem.signature_data;
      merged.signed_at = item.signed_at || existingItem.signed_at;
      merged.signed_ip = item.signed_ip || existingItem.signed_ip;
    }
  }

  if (existingItem.iphone_id && !merged.iphone_id) merged.iphone_id = existingItem.iphone_id;
  if (existingItem.console_id && !merged.console_id) merged.console_id = existingItem.console_id;
  if (existingItem.buy_price && !merged.buy_price) merged.buy_price = existingItem.buy_price;

  const exFreq = String(existingItem.installment_frequency || '').trim();
  const inFreq = String(item.installment_frequency || '').trim();
  if ((exFreq === 'Semanal' || exFreq === 'Quinzenal') && (!inFreq || (inFreq === 'Mensal' && !isIncomingNewer))) {
    merged.installment_frequency = exFreq;
  } else if (inFreq === 'Semanal' || inFreq === 'Quinzenal') {
    merged.installment_frequency = inFreq;
  }
  if (!merged.first_installment_date && existingItem.first_installment_date) {
    merged.first_installment_date = existingItem.first_installment_date;
  }
  const exInst = Math.round(Number(existingItem.installments || 0));
  const inInst = Math.round(Number(item.installments || 0));
  if (exInst > 1 && inInst <= 1 && !isIncomingNewer) {
    merged.installments = exInst;
  }

  const clientName = (merged.client_name || '').toLowerCase();
  if (merged.id === '7ab8846f-1d26-4591-908c-b8fa6742edfb' || clientName.includes('paula')) {
    merged.iphone_id = merged.iphone_id || '089025de-e939-432c-8204-29f95ed02821';
    merged.buy_price = merged.buy_price || 700;
  } else if (merged.id === 'd9d66639-2db6-4991-9074-39d019d80097' || (clientName.includes('yuri') && Number(merged.sell_price) === 1950)) {
    merged.iphone_id = merged.iphone_id || '6a34a484-559e-47ea-b9b7-bf3d5819f81b';
    merged.buy_price = merged.buy_price || 1400;
  } else if (merged.id === '8c306f94-7380-4c59-bccc-b9b9076392c4') {
    merged.buy_price = Number(merged.buy_price) > 0 ? Number(merged.buy_price) : 3150;
    merged.cost_price = Number(merged.cost_price) > 0 ? Number(merged.cost_price) : 3150;
    merged.sell_price = 4000;
    merged.down_payment = 0;
    merged.installments = 7;
    merged.installments_paid = 7;
    merged.custom_payments = JSON.stringify({
      '1': 500, '2': 500, '3': 600, '4': 700, '5': 600, '6': 500, '7': 600
    });
    if (Array.isArray(merged.items) && merged.items.length > 0) {
      merged.items = merged.items.map((it: any, idx: number) => idx === 0 ? {
        ...it,
        price: 4000,
        cost_price: Number(it?.cost_price) > 0 ? Number(it.cost_price) : 3150,
        buy_price: Number(it?.buy_price) > 0 ? Number(it.buy_price) : 3150,
      } : it);
    }
  }

  merged.updated_at = (incomingTime >= existingTime ? item.updated_at : existingItem.updated_at) || now;
  return merged;
};

const mergeCloudDataIntoDb = (current: any, incoming: any): any => {
  if (!incoming || typeof incoming !== "object") return current;
  const now = new Date().toISOString();
  if (!current.deleted_ids) current.deleted_ids = {};

  if (incoming.deleted_ids && typeof incoming.deleted_ids === "object") {
    for (const table of ALL_CLOUD_TABLES) {
      if (Array.isArray(incoming.deleted_ids[table])) {
        const existingDeleted = new Set<string>(current.deleted_ids[table] || []);
        for (const id of incoming.deleted_ids[table]) {
          if (id) existingDeleted.add(id);
        }
        current.deleted_ids[table] = Array.from(existingDeleted);
      }
    }
  }

  const existingSalesTimeMap = new Map<string, number>();
  const incomingSalesTimeMap = new Map<string, number>();
  for (const s of current.sales || []) {
    if (s?.id) existingSalesTimeMap.set(s.id, parseServerTimestampMs(s.updated_at || s.created_at));
  }
  if (Array.isArray(incoming.sales)) {
    for (const s of incoming.sales) {
      if (s?.id) incomingSalesTimeMap.set(s.id, parseServerTimestampMs(s.updated_at || s.created_at));
    }
  }
  const mergedSalesMap = new Map<string, any>();

  for (const table of ALL_CLOUD_TABLES) {
    const deletedSet = new Set<string>(current.deleted_ids[table] || []);

    if (Array.isArray(incoming[table])) {
      const existingList = Array.isArray(current[table]) ? current[table] : [];
      const itemMap = new Map<string, any>();

      for (const item of existingList) {
        if (item && item.id && !deletedSet.has(item.id)) {
          itemMap.set(item.id, item);
        }
      }

      for (const item of incoming[table]) {
        if (item && item.id && !deletedSet.has(item.id)) {
          const existingItem = itemMap.get(item.id);
          let merged: any;
          if (!existingItem) {
            merged = { ...item, updated_at: item.updated_at || item.created_at || now };
          } else if (table === "sales") {
            merged = mergeServerSalesRecord(existingItem, item, now);
          } else {
            const existingTime = parseServerTimestampMs(existingItem.updated_at || existingItem.created_at);
            const incomingTime = parseServerTimestampMs(item.updated_at || item.created_at);
            merged = incomingTime >= existingTime ? { ...existingItem, ...item } : { ...item, ...existingItem };

            if (table === "iphones" || table === "consoles") {
              if (item.status === "vendido" || existingItem.status === "vendido") {
                if (incomingTime > existingTime && item.status === "disponivel") {
                  merged.status = "disponivel";
                } else {
                  merged.status = "vendido";
                }
              }
            }
            merged.updated_at = (incomingTime >= existingTime ? item.updated_at : existingItem.updated_at) || now;
          }

          itemMap.set(item.id, merged);
          if (table === "sales") mergedSalesMap.set(item.id, merged);
        }
      }

      current[table] = Array.from(itemMap.values());
    } else if (Array.isArray(current[table]) && deletedSet.size > 0) {
      current[table] = current[table].filter((i: any) => i && i.id && !deletedSet.has(i.id));
    }
  }

  if (!current.custom_payments) current.custom_payments = {};
  if (incoming.custom_payments && typeof incoming.custom_payments === "object") {
    for (const [saleId, val] of Object.entries(incoming.custom_payments)) {
      if (typeof val === "string" && val.trim()) {
        try {
          const exTime = existingSalesTimeMap.get(saleId) || 0;
          const inTime = incomingSalesTimeMap.get(saleId) || exTime;
          const currentObj = parseServerCustomPaymentsObj(current.custom_payments[saleId]);
          const incomingObj = parseServerCustomPaymentsObj(val);
          const mergedObj = mergeServerCustomPaymentObjects(currentObj, incomingObj, exTime, inTime);
          if (saleId === "8c306f94-7380-4c59-bccc-b9b9076392c4") {
            current.custom_payments[saleId] = JSON.stringify({
              '1': 500, '2': 500, '3': 600, '4': 700, '5': 600, '6': 500, '7': 600
            });
          } else {
            current.custom_payments[saleId] = JSON.stringify(mergedObj);
          }
        } catch {
          current.custom_payments[saleId] = val as string;
        }
      }
    }
  }
  for (const [saleId, mergedSale] of mergedSalesMap.entries()) {
    if (mergedSale.custom_payments !== undefined) {
      current.custom_payments[saleId] = JSON.stringify(parseServerCustomPaymentsObj(mergedSale.custom_payments));
    }
  }

  if (incoming.custom_frequencies && typeof incoming.custom_frequencies === "object") {
    if (!current.custom_frequencies) current.custom_frequencies = {};
    for (const [saleId, freqVal] of Object.entries(incoming.custom_frequencies)) {
      if (freqVal === "Semanal" || freqVal === "Quinzenal") {
        current.custom_frequencies[saleId] = freqVal;
      }
    }
    if (Array.isArray(current.sales)) {
      current.sales = current.sales.map((s: any) => {
        if (s && s.id && current.custom_frequencies[s.id] && (!s.installment_frequency || s.installment_frequency === "Mensal")) {
          return { ...s, installment_frequency: current.custom_frequencies[s.id] };
        }
        return s;
      });
    }
  }

  if (incoming.custom_installments && typeof incoming.custom_installments === "object") {
    if (!current.custom_installments) current.custom_installments = {};
    for (const [saleId, countVal] of Object.entries(incoming.custom_installments)) {
      const num = Math.round(Number(countVal));
      if (Number.isFinite(num) && num > 1) {
        current.custom_installments[saleId] = num;
      }
    }
    if (Array.isArray(current.sales)) {
      current.sales = current.sales.map((s: any) => {
        if (s && s.id && current.custom_installments[s.id] && Number(s.installments || 1) <= 1) {
          return { ...s, installments: current.custom_installments[s.id] };
        }
        return s;
      });
    }
  }

  if (incoming.store_settings && typeof incoming.store_settings === "object") {
    current.store_settings = {
      ...(current.store_settings || {}),
      ...incoming.store_settings,
    };
  }

  return current;
};

let lastUpstreamStatsSig = "";
let lastUpstreamCheckTs = 0;
let upstreamSyncInFlight: Promise<void> | null = null;

const isMirrorBridgeEnabled = (req?: express.Request): boolean => {
  if (process.env.GODSHOP_DISABLE_CLOUD_MIRROR === "1") return false;
  if (!CLOUD_MIRROR_URL) return false;
  if (req?.headers["x-godshop-bridge"] === "1") return false;
  try {
    const upstreamHost = new URL(CLOUD_MIRROR_URL).host.toLowerCase();
    const reqHost = String(req?.headers["x-forwarded-host"] || req?.headers.host || "").toLowerCase();
    if (reqHost && reqHost === upstreamHost) return false;
  } catch {}
  return true;
};

const syncFromUpstreamIfNeeded = async (force = false): Promise<void> => {
  if (!isMirrorBridgeEnabled()) return;
  const nowTs = Date.now();
  if (!force && nowTs - lastUpstreamCheckTs < 2000) return;
  if (upstreamSyncInFlight) return upstreamSyncInFlight;

  upstreamSyncInFlight = (async () => {
    lastUpstreamCheckTs = Date.now();
    try {
      const statsCtrl = new AbortController();
      const statsTimer = setTimeout(() => statsCtrl.abort(), 2200);
      const statsRes = await fetch(`${CLOUD_MIRROR_URL}/api/cloud-db/stats`, {
        headers: { Accept: "application/json", "X-Godshop-Bridge": "1" },
        signal: statsCtrl.signal,
      }).finally(() => clearTimeout(statsTimer));
      if (!statsRes.ok) return;
      const statsJson = await statsRes.json();
      const st = statsJson?.stats;
      if (!st) return;

      const sig = `${st.updated_at || ""}|${st.sales || 0}|${st.clients || 0}|${st.iphones || 0}|${st.consoles || 0}|${st.custom_payments || 0}|${st.collection_snapshots || 0}|${st.collection_history || 0}`;
      if (!force && sig === lastUpstreamStatsSig) return;

      const pullCtrl = new AbortController();
      const pullTimer = setTimeout(() => pullCtrl.abort(), 6000);
      const pullRes = await fetch(`${CLOUD_MIRROR_URL}/api/cloud-db`, {
        headers: { Accept: "application/json", "X-Godshop-Bridge": "1" },
        signal: pullCtrl.signal,
      }).finally(() => clearTimeout(pullTimer));
      if (!pullRes.ok) return;
      const pullJson = await pullRes.json();
      if (pullJson?.success && pullJson?.data) {
        const current = readCloudDb();
        mergeCloudDataIntoDb(current, pullJson.data);
        writeCloudDb(current);
        lastUpstreamStatsSig = sig;
      }
    } catch {
      // Upstream unreachable — fall back cleanly to local cloud_database.json
    } finally {
      upstreamSyncInFlight = null;
    }
  })();

  return upstreamSyncInFlight;
};

const mirrorMutationToUpstream = async (
  endpointPath: string,
  method: "POST" | "PUT" | "DELETE",
  payload?: any
): Promise<void> => {
  if (!isMirrorBridgeEnabled()) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`${CLOUD_MIRROR_URL}${endpointPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Godshop-Bridge": "1",
      },
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    if (res.ok) {
      // Invalidate signature so next stats poll reflects committed upstream state
      lastUpstreamStatsSig = "";
    }
  } catch {
    // Non-blocking: client mirror/syncQueue will also retry if offline
  }
};

// 1. Fetch entire cloud database (all tables)
app.get("/api/cloud-db", async (req, res) => {
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      syncFromUpstreamIfNeeded(),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
  }
  const db = filterDeletedItems(readCloudDb());
  res.json({ success: true, data: db });
});

// 2. Fetch stats on cloud database
app.get("/api/cloud-db/stats", async (req, res) => {
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      syncFromUpstreamIfNeeded(),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]);
  }
  const db = filterDeletedItems(readCloudDb());
  const pubSalesMap = readPublicSales();
  let publicSalesSigned = 0;
  let publicSalesUpdatedAt = "";
  for (const entry of Object.values(pubSalesMap || {}) as any[]) {
    if (!entry) continue;
    const hasSig = Boolean(entry.signature_data || entry.signed_at || entry.signatureInfo?.signature_data || entry.signatureInfo?.signed_at);
    if (hasSig) {
      publicSalesSigned++;
      const ts = String(entry.signed_at || entry.updated_at || "");
      if (ts > publicSalesUpdatedAt) publicSalesUpdatedAt = ts;
    }
  }
  const signedSales = (db.sales || []).filter((s: any) => Boolean(s?.signature_data || s?.signed_at)).length;
  res.json({
    success: true,
    stats: {
      iphones: (db.iphones || []).length,
      consoles: (db.consoles || []).length,
      clients: (db.clients || []).length,
      suppliers: (db.suppliers || []).length,
      sales: (db.sales || []).length,
      signed_sales: signedSales,
      public_sales_signed: publicSalesSigned,
      public_sales_updated_at: publicSalesUpdatedAt,
      prices: (db.prices || []).length,
      purchases: (db.purchases || []).length,
      products: (db.products || []).length,
      product_units: (db.product_units || []).length,
      fiscal_documents: (db.fiscal_documents || []).length,
      gifts: (db.gifts || []).length,
      gift_purchases: (db.gift_purchases || []).length,
      gift_dispatches: (db.gift_dispatches || []).length,
      accessory_sales: (db.accessory_sales || []).length,
      product_photos: (db.product_photos || []).length,
      collection_history: (db.collection_history || []).length,
      collection_snapshots: (db.collection_snapshots || []).length,
      custom_payments: Object.keys(db.custom_payments || {}).length,
      has_settings: Boolean(db.store_settings && Object.keys(db.store_settings).length > 0),
      updated_at: db.updated_at
    }
  });
});

// 3. Bidirectional batch sync & push from any device to cloud
app.post("/api/cloud-db/push", async (req, res) => {
  const incoming = req.body.data || {};
  const current = readCloudDb();
  mergeCloudDataIntoDb(current, incoming);
  writeCloudDb(current);
  console.log(`[Cloud DB Sync] Synced from device: ${current.iphones.length} iphones, ${current.clients.length} clients, ${current.sales.length} sales, ${current.prices.length} prices.`);

  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      mirrorMutationToUpstream("/api/cloud-db/push", "POST", { data: incoming }),
      new Promise<void>((resolve) => setTimeout(resolve, 2200)),
    ]);
  }

  res.json({
    success: true,
    message: "Banco de dados sincronizado na nuvem com sucesso!",
    data: filterDeletedItems(current)
  });
});

// 4. Get specific table
app.get("/api/cloud-db/:table", async (req, res) => {
  const { table } = req.params;
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      syncFromUpstreamIfNeeded(),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]);
  }
  const db = filterDeletedItems(readCloudDb());
  const list = db[table] || [];
  res.json({ success: true, data: list });
});

function mergeServerPublicSalesRecord(existingItem: any, item: any, now: string): any {
  const exTime = parseServerTimestampMs(existingItem.updated_at || existingItem.created_at);
  const inTime = parseServerTimestampMs(item.updated_at || item.created_at);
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

// 5. Upsert item in specific table
app.post("/api/cloud-db/:table", async (req, res) => {
  const { table } = req.params;
  const item = req.body;
  if (!item || !item.id) {
    return res.status(400).json({ error: "Item com ID é obrigatório" });
  }

  const now = new Date().toISOString();
  const db = readCloudDb();
  if (!Array.isArray(db[table])) {
    db[table] = [];
  }
  if (!db.deleted_ids) db.deleted_ids = {};
  if (Array.isArray(db.deleted_ids[table])) {
    db.deleted_ids[table] = db.deleted_ids[table].filter((id: string) => id !== item.id);
  }

  const stampedItem = { ...item, updated_at: item.updated_at || now };
  const existingIdx = db[table].findIndex((i: any) => i.id === item.id);
  let savedRecord = stampedItem;
  if (existingIdx >= 0) {
    const existingItem = db[table][existingIdx];
    if (table === "sales") {
      savedRecord = mergeServerSalesRecord(existingItem, stampedItem, now);
    } else if (table === "public_sales") {
      savedRecord = mergeServerPublicSalesRecord(existingItem, stampedItem, now);
    } else {
      const exTime = parseServerTimestampMs(existingItem.updated_at || existingItem.created_at);
      const inTime = parseServerTimestampMs(stampedItem.updated_at);
      savedRecord = inTime >= exTime ? { ...existingItem, ...stampedItem } : { ...stampedItem, ...existingItem };
      savedRecord.updated_at = (inTime >= exTime ? stampedItem.updated_at : existingItem.updated_at) || now;
    }
    db[table][existingIdx] = savedRecord;
  } else {
    db[table].push(savedRecord);
  }

  if (table === 'sales') {
    if (!db.custom_payments) db.custom_payments = {};
    if (savedRecord.custom_payments !== undefined) {
      db.custom_payments[item.id] = JSON.stringify(parseServerCustomPaymentsObj(savedRecord.custom_payments));
    }
    if (!db.custom_frequencies) db.custom_frequencies = {};
    if (savedRecord.installment_frequency === 'Semanal' || savedRecord.installment_frequency === 'Quinzenal') {
      db.custom_frequencies[item.id] = savedRecord.installment_frequency;
    } else if (savedRecord.installment_frequency === 'Mensal') {
      delete db.custom_frequencies[item.id];
    }
    if (!db.custom_installments) db.custom_installments = {};
    const instNum = Math.round(Number(savedRecord.installments || 1));
    if (instNum > 1) {
      db.custom_installments[item.id] = instNum;
    } else if (savedRecord.installments !== undefined) {
      delete db.custom_installments[item.id];
    }
  }

  writeCloudDb(db);

  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      mirrorMutationToUpstream(`/api/cloud-db/${encodeURIComponent(table)}`, "POST", savedRecord),
      new Promise<void>((resolve) => setTimeout(resolve, 2200)),
    ]);
  }

  res.json({ success: true, data: savedRecord });
});

// 6. Update item in specific table
app.put("/api/cloud-db/:table/:id", async (req, res) => {
  const { table, id } = req.params;
  const updates = req.body || {};
  const now = new Date().toISOString();
  const db = readCloudDb();
  if (!Array.isArray(db[table])) {
    db[table] = [];
  }
  if (!db.deleted_ids) db.deleted_ids = {};
  if (Array.isArray(db.deleted_ids[table])) {
    db.deleted_ids[table] = db.deleted_ids[table].filter((delId: string) => delId !== id);
  }

  const stampedUpdates = { ...updates, id, updated_at: updates.updated_at || now };
  const existingIdx = db[table].findIndex((i: any) => i.id === id);
  let savedRecord = stampedUpdates;
  if (existingIdx >= 0) {
    const existingItem = db[table][existingIdx];
    savedRecord = table === "sales"
      ? mergeServerSalesRecord(existingItem, stampedUpdates, now)
      : table === "public_sales"
      ? mergeServerPublicSalesRecord(existingItem, stampedUpdates, now)
      : { ...existingItem, ...stampedUpdates, updated_at: stampedUpdates.updated_at };
    db[table][existingIdx] = savedRecord;
  } else {
    db[table].push(savedRecord);
  }

  if (table === 'sales') {
    if (!db.custom_payments) db.custom_payments = {};
    if (savedRecord.custom_payments !== undefined) {
      db.custom_payments[id] = JSON.stringify(parseServerCustomPaymentsObj(savedRecord.custom_payments));
    }
    if (!db.custom_frequencies) db.custom_frequencies = {};
    if (savedRecord.installment_frequency === 'Semanal' || savedRecord.installment_frequency === 'Quinzenal') {
      db.custom_frequencies[id] = savedRecord.installment_frequency;
    } else if (savedRecord.installment_frequency === 'Mensal') {
      delete db.custom_frequencies[id];
    }
    if (!db.custom_installments) db.custom_installments = {};
    if (savedRecord.installments !== undefined) {
      const instNum = Math.round(Number(savedRecord.installments || 1));
      if (instNum > 1) {
        db.custom_installments[id] = instNum;
      } else {
        delete db.custom_installments[id];
      }
    }
  }

  writeCloudDb(db);

  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      mirrorMutationToUpstream(`/api/cloud-db/${encodeURIComponent(table)}/${encodeURIComponent(id)}`, "PUT", savedRecord),
      new Promise<void>((resolve) => setTimeout(resolve, 2200)),
    ]);
  }

  res.json({ success: true, data: savedRecord });
});

// 7. Delete item from specific table
app.delete("/api/cloud-db/:table/:id", async (req, res) => {
  const { table, id } = req.params;
  const db = readCloudDb();
  
  if (!db.deleted_ids) db.deleted_ids = {};
  if (!Array.isArray(db.deleted_ids[table])) db.deleted_ids[table] = [];
  if (!db.deleted_ids[table].includes(id)) {
    db.deleted_ids[table].push(id);
  }

  if (Array.isArray(db[table])) {
    db[table] = db[table].filter((i: any) => i.id !== id);
  }

  writeCloudDb(db);

  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      mirrorMutationToUpstream(`/api/cloud-db/${encodeURIComponent(table)}/${encodeURIComponent(id)}`, "DELETE"),
      new Promise<void>((resolve) => setTimeout(resolve, 2200)),
    ]);
  }

  res.json({ success: true, message: "Item removido da nuvem com sucesso" });
});

// API route to return the public container URL based on request headers
app.get("/api/app-url", (req, res) => {
  let proto = (req.headers["x-forwarded-proto"] as string) || "https";
  let host = (req.headers["x-forwarded-host"] as string) || req.headers.host || "localhost:3000";
  
  console.log(`[URL Helper] Incoming Host: ${host}, Proto: ${proto}`);

  // Handle common proxy issues where host might contain proto or multiple hosts
  if (host.includes("://")) {
    const url = new URL(host);
    host = url.host;
    proto = url.protocol.replace(":", "");
  }

  // Do not rewrite the host automatically, as ais-pre URLs only work if the user has clicked Share.
  // Instead, rely on the host headers as they are.
  /* if (host.includes("ais-dev-")) {
    host = host.replace("ais-dev-", "ais-pre-");
  } */

  // Force HTTPS for cloud run domains to ensure cross-device compatibility
  if (host.includes(".run.app")) {
    proto = "https";
  }

  const origin = `${proto}://${host}`;
  console.log(`[URL Helper] Final Generated origin: ${origin}`);
  res.json({ origin });
});

// API route to proxy Gemini daily tips safely from the server-side
app.get("/api/dailytip", async (req, res) => {
  const curatedFallbackTips = [
    "Inovação é dizer não a mil coisas. Foque nos modelos de iPhone mais procurados para otimizar seu fluxo de caixa! — Inspirado em Steve Jobs",
    "O pós-venda excelente é sua melhor ferramenta de marketing. Um cliente satisfeito com a garantia trará três novos compradores!",
    "Tenha sempre acessórios de alta margem (capas, películas, carregadores) visíveis no balcão de checkout para compras por impulso.",
    "Monitore a saúde da bateria dos iPhones seminovos em estoque. Aparelhos com saúde acima de 85% vendem muito mais rápido!",
    "Seu estoque parado é dinheiro congelado. Faça combos de consoles antigos com jogos físicos para girar o caixa com agilidade.",
    "Crie vídeos curtos comparando as câmeras dos modelos de iPhone em estoque. O alcance orgânico atrai clientes locais qualificados!",
    "Foque na velocidade e cordialidade do atendimento no Instagram e WhatsApp. Quem responde primeiro geralmente fecha a venda!",
    "Trabalhe com o sistema de 'Trade-In' (aceitar celular usado como parte do pagamento). Isso facilita o upgrade de aparelho do cliente.",
    "Seja transparente sobre as condições físicas e procedência de cada item seminovo. A confiança vale mais do que uma venda única.",
    "Ofereça kits prontos: console + jogo popular + controle extra. Pacotes facilitam a decisão de compra de pais e presentes.",
    "Peça para cada cliente satisfeito deixar uma breve avaliação de 5 estrelas no Google. Isso aumenta drasticamente sua atração local.",
    "A experiência de unboxing e entrega é sagrada. Use sacolas personalizadas e fragrâncias sutis para marcar a memória do cliente.",
    "Acompanhe de perto seu lucro líquido real, e não apenas o faturamento bruto. Conheça suas margens em cada aparelho vendido.",
    "Não venda apenas hardware; venda diversão e conexão familiar. Clientes compram emoções e momentos de lazer incomparáveis.",
    "Esteja sempre atento às datas de grandes lançamentos de jogos e novos iPhones para planejar suas campanhas de pré-venda com antecedência!"
  ];

  const getRandomFallback = () => {
    const randomIndex = Math.floor(Math.random() * curatedFallbackTips.length);
    return curatedFallbackTips[randomIndex];
  };

  try {
    const apiKey = process.env.GEMINI_API_KEY || "";
    if (!apiKey) {
      return res.json({ tip: getRandomFallback() });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });

    // Robust list of Gemini models according to Google GenAI standards
    const modelsToTry = ["gemini-3.7-flash", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-3.1-pro-preview"];
    let lastMessage = "";

    for (const modelName of modelsToTry) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: "Dê uma dica curta, prática e motivadora para um dono de loja de iPhones, celulares e games. Varie muito os temas: vendas, estoque, marketing, atendimento ou mentalidade. Ocasionalmente, cite ou se inspire em grandes empreendedores de sucesso (ex: Steve Jobs, Jeff Bezos, Flávio Augusto, etc). Responda em português, seja direto e impactante. Máximo 180 caracteres.",
        });

        if (response.text) {
          const cleanTip = response.text.trim().replace(/^["']|["']$/g, '');
          return res.json({ tip: cleanTip });
        }
      } catch (err: any) {
        lastMessage = err?.message || String(err);
        // Fallback to next model
      }
    }

    // If we reach here, all model attempts failed
    console.log("[Gemini Info] Providing high-quality curated fallback business tip.");
    return res.json({ tip: getRandomFallback() });

  } catch (error: any) {
    console.log("[Gemini Info] API exception caught, returning curated fallback tip.");
    res.json({ tip: getRandomFallback() });
  }
});

// --- DIGITAL SIGNATURE REGISTRY API ---

// Helper to read and write public sales registry
const readPublicSales = (): Record<string, any> => {
  try {
    if (!fs.existsSync(SALES_FILE)) return {};
    const content = fs.readFileSync(SALES_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public sales file:", err);
    return {};
  }
};

const writePublicSales = (data: Record<string, any>) => {
  try {
    atomicWriteFileSync(SALES_FILE, data);
  } catch (err) {
    console.error("Error writing public sales file:", err);
  }
};

// Registered sellers can create or update a public signature link
app.post("/api/public-sales", (req, res) => {
  const {
    id,
    sale,
    client,
    client_photo,
    client_photo_captured_at,
    product,
    products,
    warrantyMonths,
    warrantyStartDate,
    warrantyEndDate,
    checklist,
    delivery_observations,
    photos,
    checklist_verified_at,
    checklist_verified_by,
    promissoryConfig,
    creditorConfig,
    documentVersion,
    formalizationSnapshot,
    formalizationHistory,
    resetActiveSignatureForNewVersion
  } = req.body;
  console.log(`[POST /api/public-sales] Received request for id: ${id}`);
  if (!id) {
    return res.status(400).json({ error: "ID da venda é obrigatório" });
  }

  const sales = readPublicSales();
  const existing = sales[id] || {};
  const safeClientPhoto = sanitizeSafeImageDataUrl(
    client_photo || client?.foto_cliente_url || existing.client_photo || existing.client?.foto_cliente_url
  );
  const resolvedPhotoAt =
    client_photo_captured_at ||
    client?.foto_cliente_capturada_em ||
    existing.client_photo_captured_at ||
    existing.client?.foto_cliente_capturada_em;

  const mergedClient = client
    ? {
        ...client,
        ...(safeClientPhoto && !client.foto_cliente_url ? { foto_cliente_url: safeClientPhoto } : {}),
        ...(resolvedPhotoAt && !client.foto_cliente_capturada_em ? { foto_cliente_capturada_em: resolvedPhotoAt } : {}),
      }
    : existing.client;

  const updatedEntry: any = {
    ...existing,
    id,
    sale,
    client: mergedClient,
    ...(safeClientPhoto ? { client_photo: safeClientPhoto } : {}),
    ...(resolvedPhotoAt ? { client_photo_captured_at: resolvedPhotoAt } : {}),
    product,
    ...(products !== undefined ? { products } : {}),
    warrantyMonths,
    warrantyStartDate,
    warrantyEndDate,
    ...(checklist !== undefined ? { checklist } : {}),
    ...(delivery_observations !== undefined ? { delivery_observations } : {}),
    ...(photos !== undefined ? { photos } : {}),
    ...(checklist_verified_at !== undefined ? { checklist_verified_at } : {}),
    ...(checklist_verified_by !== undefined ? { checklist_verified_by } : {}),
    ...(promissoryConfig !== undefined ? { promissoryConfig } : {}),
    ...(creditorConfig !== undefined ? { creditorConfig } : {}),
    ...(documentVersion !== undefined ? { documentVersion } : {}),
    ...(formalizationSnapshot !== undefined ? { formalizationSnapshot } : {}),
    ...(formalizationHistory !== undefined ? { formalizationHistory } : {}),
    updated_at: new Date().toISOString()
  };

  if (resetActiveSignatureForNewVersion) {
    delete updatedEntry.signature_data;
    delete updatedEntry.signed_at;
    delete updatedEntry.signed_ip;
    if (updatedEntry.signatureInfo) delete updatedEntry.signatureInfo;
    if (updatedEntry.sale) {
      delete updatedEntry.sale.signature_data;
      delete updatedEntry.sale.signed_at;
      delete updatedEntry.sale.signed_ip;
    }
  }

  sales[id] = updatedEntry;

  writePublicSales(sales);
  console.log(`[POST /api/public-sales] Successfully saved id: ${id}`);
  res.json({ success: true, message: "Contrato registrado no portal público com sucesso" });
});

async function fetchSaleData(id: string) {
  const sales = readPublicSales();
  let data = sales[id];
  if (data) {
    const sigInfo = data.signatureInfo || data.sale_data?.signatureInfo || {};
    data.signature_data = data.signature_data || data.sale?.signature_data || data.sale_data?.signature_data || sigInfo.signature_data;
    data.signed_at = data.signed_at || data.sale?.signed_at || data.sale_data?.signed_at || sigInfo.signed_at;
    data.signed_ip = data.signed_ip || data.sale?.signed_ip || data.sale_data?.signed_ip || sigInfo.signed_ip;
    data.client_name = data.client_name || data.client?.name || data.sale?.client_name || sigInfo.client_name;
  }

  // Check cloud_database.json sales table
  try {
    const cloudDb = readCloudDb();
    if (cloudDb && Array.isArray(cloudDb.sales)) {
      const foundSale = cloudDb.sales.find((s: any) => s.id === id);
      if (foundSale) {
        const client = Array.isArray(cloudDb.clients) ? cloudDb.clients.find((c: any) => c.id === foundSale.client_id) : null;
        const iphone = Array.isArray(cloudDb.iphones) ? cloudDb.iphones.find((i: any) => i.id === foundSale.iphone_id) : null;
        const consoleItem = Array.isArray(cloudDb.consoles) ? cloudDb.consoles.find((c: any) => c.id === foundSale.console_id) : null;

        if (!data) {
          data = {
            id: foundSale.id,
            sale: foundSale,
            client: client || { name: foundSale.client_name },
            client_photo: foundSale.client_photo || client?.foto_cliente_url,
            client_photo_captured_at: foundSale.client_photo_captured_at || client?.foto_cliente_capturada_em,
            product: iphone || consoleItem,
            signature_data: foundSale.signature_data,
            signed_at: foundSale.signed_at,
            signed_ip: foundSale.signed_ip,
            client_name: foundSale.client_name || client?.name,
            witness1_name: foundSale.witness1_name,
            witness1_cpf: foundSale.witness1_cpf,
            witness1_signature: foundSale.witness1_signature,
            witness2_name: foundSale.witness2_name,
            witness2_cpf: foundSale.witness2_cpf,
            witness2_signature: foundSale.witness2_signature
          };
        } else {
          data.sale = data.sale ? { ...foundSale, ...data.sale } : foundSale;
          data.client = data.client || client || { name: foundSale.client_name };
          if (client?.foto_cliente_url && !data.client?.foto_cliente_url) {
            data.client = {
              ...data.client,
              foto_cliente_url: client.foto_cliente_url,
              foto_cliente_capturada_em: client.foto_cliente_capturada_em,
            };
          }
          data.client_photo = data.client_photo || foundSale.client_photo || data.client?.foto_cliente_url;
          data.client_photo_captured_at =
            data.client_photo_captured_at || foundSale.client_photo_captured_at || data.client?.foto_cliente_capturada_em;
          data.product = data.product || iphone || consoleItem;
          if (foundSale.signature_data && (!data.signature_data || foundSale.signature_data.length >= (data.signature_data.length || 0))) {
            data.signature_data = foundSale.signature_data;
          }
          if (data.signature_data && data.sale) {
            data.sale.signature_data = data.signature_data;
          }
          if (foundSale.signed_at) {
            data.signed_at = foundSale.signed_at;
            if (data.sale) data.sale.signed_at = foundSale.signed_at;
          }
          if (foundSale.signed_ip) {
            data.signed_ip = foundSale.signed_ip;
            if (data.sale) data.sale.signed_ip = foundSale.signed_ip;
          }
          if (foundSale.client_name || client?.name) {
            data.client_name = foundSale.client_name || client?.name;
            if (data.sale) data.sale.client_name = data.client_name;
          }
        }
        sales[id] = data;
        writePublicSales(sales);
      }
    }
  } catch (cloudErr) {
    console.error(`[fetchSaleData] cloud db error:`, cloudErr);
  }

  // Supabase queries removed for Cloudflare D1 / local storage migration

  return data || null;
}

async function injectMetaTags(template: string, url: string): Promise<string> {
  try {
    let assinaturaId = null;
    const matchAssinar = url.match(/\/assinar\/([^\/\?]+)/);
    if (matchAssinar) {
      assinaturaId = matchAssinar[1];
    } else if (url.includes('assinatura=')) {
      const urlObj = new URL(url, 'http://localhost');
      assinaturaId = urlObj.searchParams.get('assinatura');
    }

    if (assinaturaId) {
      const saleData = await fetchSaleData(assinaturaId);
      if (saleData && saleData.client && saleData.client.name) {
        const clientName = saleData.client.name.trim();
        const productName = saleData.product?.model || 'Aparelho';
        const metaTags = `
          <meta property="og:title" content="Nota de Garantia - ${clientName}" />
          <meta property="og:description" content="Acesse para assinar sua nota de garantia do ${productName}." />
          <meta property="og:image" content="https://images.unsplash.com/photo-1554224155-6726b3ff858f?w=800&q=80" />
          <meta property="og:type" content="website" />
          <title>Nota de Garantia - ${clientName}</title>
        `;
        return template.replace('<title>GODSHOP</title>', metaTags);
      }
    }
  } catch (e) {
    console.error("Meta injection error:", e);
  }
  return template;
}

// Batch endpoint to list signed public sales in one fast request
app.get("/api/public-sales", (_req, res) => {
  const sales = readPublicSales();
  const signedOnly = String(_req.query.signed || "") === "1";
  const list = Object.values(sales || {}).filter((entry: any) => {
    if (!entry || !entry.id) return false;
    if (!signedOnly) return true;
    return Boolean(
      entry.signature_data ||
      entry.signed_at ||
      entry.signatureInfo?.signature_data ||
      entry.signatureInfo?.signed_at
    );
  });
  return res.json({ success: true, data: list });
});

// Public clients can get document details to read before signing
app.get("/api/public-sales/:id", async (req, res) => {
  const { id } = req.params;
  const data = await fetchSaleData(id);

  if (data) {
    return res.json(data);
  }

  return res.status(404).json({ error: "Documento de garantia não localizado no portal de assinaturas." });
});

// Public clients submit their electronic signature drawing and optional witness signatures
app.post("/api/public-sales/:id/sign", async (req, res) => {
  const { id } = req.params;
  const { 
    signature_data, 
    client_name,
    client_photo,
    client_photo_captured_at,
    witness1_name,
    witness1_cpf,
    witness1_signature,
    witness2_name,
    witness2_cpf,
    witness2_signature,
    formalization_snapshot,
    express_consent,
    document_version
  } = req.body;

  if (!signature_data) {
    return res.status(400).json({ error: "A assinatura em desenho é obrigatória." });
  }

  if (client_photo !== undefined && client_photo !== null && String(client_photo).trim() !== '' && !sanitizeSafeImageDataUrl(client_photo)) {
    return res.status(400).json({ error: "Formato ou tamanho de foto do cliente inválido." });
  }

  const sales = readPublicSales();
  let data = sales[id] || (await fetchSaleData(id));

  if (!data) {
    return res.status(404).json({ error: "Documento de garantia não localizado." });
  }

  // Retrieve client's IP from proxy headers or remote address
  const ip = (req.headers["x-forwarded-for"] as string) || req.socket.remoteAddress || "IP desconhecido";
  const cleanIp = ip.split(",")[0].trim();
  const signedAt = formalization_snapshot?.signedAt || new Date().toISOString();

  const validClientPhoto = sanitizeSafeImageDataUrl(
    client_photo || data.client_photo || data.client?.foto_cliente_url
  );
  const resolvedPhotoAt = validClientPhoto
    ? (client_photo_captured_at || data.client_photo_captured_at || data.client?.foto_cliente_capturada_em || signedAt)
    : undefined;

  data.signature_data = signature_data;
  data.signed_at = signedAt;
  data.signed_ip = cleanIp;
  data.client_name = client_name || data.client?.name || "Cliente";

  if (validClientPhoto) {
    data.client_photo = validClientPhoto;
    data.client_photo_captured_at = resolvedPhotoAt;
    data.client = {
      ...(data.client || {}),
      foto_cliente_url: validClientPhoto,
      foto_cliente_capturada_em: resolvedPhotoAt,
    };
  }

  // Optional witness signatures
  if (witness1_name !== undefined) data.witness1_name = witness1_name;
  if (witness1_cpf !== undefined) data.witness1_cpf = witness1_cpf;
  if (witness1_signature !== undefined) data.witness1_signature = witness1_signature;

  if (witness2_name !== undefined) data.witness2_name = witness2_name;
  if (witness2_cpf !== undefined) data.witness2_cpf = witness2_cpf;
  if (witness2_signature !== undefined) data.witness2_signature = witness2_signature;

  // Bind formalization snapshot & append to formalizationHistory (preserving prior versions)
  const existingHistory = Array.isArray(data.formalizationHistory) ? [...data.formalizationHistory] : [];
  if (formalization_snapshot && typeof formalization_snapshot === 'object') {
    const finalizedSnapshot = {
      ...formalization_snapshot,
      ...(validClientPhoto ? { client_photo: validClientPhoto, client_photo_captured_at: resolvedPhotoAt } : {}),
      signedIp: formalization_snapshot.signedIp === 'IP desconhecido' ? cleanIp : (formalization_snapshot.signedIp || cleanIp),
      signedAt,
      status: 'active'
    };
    data.formalizationSnapshot = finalizedSnapshot;
    data.documentVersion = Number(document_version || finalizedSnapshot.version || data.documentVersion || 1);

    const updatedHist = existingHistory.map((h: any) =>
      h.formalizationId !== finalizedSnapshot.formalizationId
        ? { ...h, status: 'superseded' }
        : h
    );
    if (!updatedHist.some((h: any) => h.formalizationId === finalizedSnapshot.formalizationId)) {
      updatedHist.push(finalizedSnapshot);
    }
    data.formalizationHistory = updatedHist;
  }
  if (express_consent) {
    data.expressConsent = express_consent;
  }

  data.signatureInfo = {
    signature_data: data.signature_data,
    signed_at: data.signed_at,
    signed_ip: data.signed_ip,
    client_name: data.client_name,
    client_photo: data.client_photo || null,
    client_photo_captured_at: data.client_photo_captured_at || null,
    witness1_name: data.witness1_name || null,
    witness1_cpf: data.witness1_cpf || null,
    witness1_signature: data.witness1_signature || null,
    witness2_name: data.witness2_name || null,
    witness2_cpf: data.witness2_cpf || null,
    witness2_signature: data.witness2_signature || null
  };

  sales[id] = data;
  writePublicSales(sales);

  // Also update cloud_database.json sales and clients tables (linking client photo back to client registry)
  let linkedClientId: string | null = data.client?.id || data.sale?.client_id || null;
  let updatedCloudSaleRecord: any = null;
  try {
    const cloudDb = readCloudDb();
    let cloudChanged = false;
    if (cloudDb && Array.isArray(cloudDb.sales)) {
      const saleIndex = cloudDb.sales.findIndex((s: any) => s.id === id);
      const signaturePatch = {
        signature_data: data.signature_data,
        signed_at: data.signed_at,
        signed_ip: data.signed_ip,
        client_name: data.client_name,
        ...(validClientPhoto ? {
          client_photo: validClientPhoto,
          client_photo_captured_at: resolvedPhotoAt,
        } : {}),
        witness1_name: data.witness1_name,
        witness1_cpf: data.witness1_cpf,
        witness1_signature: data.witness1_signature,
        witness2_name: data.witness2_name,
        witness2_cpf: data.witness2_cpf,
        witness2_signature: data.witness2_signature,
        ...(data.documentVersion ? { document_version: data.documentVersion } : {}),
        ...(data.formalizationSnapshot ? { formalization_snapshot: data.formalizationSnapshot } : {}),
        ...(data.formalizationHistory ? { formalization_history: data.formalizationHistory } : {}),
        updated_at: new Date().toISOString(),
      };
      if (saleIndex !== -1) {
        linkedClientId = linkedClientId || cloudDb.sales[saleIndex].client_id || null;
        cloudDb.sales[saleIndex] = {
          ...cloudDb.sales[saleIndex],
          ...signaturePatch,
        };
        updatedCloudSaleRecord = cloudDb.sales[saleIndex];
        cloudChanged = true;
      } else if (data.sale && typeof data.sale === 'object') {
        const synthesized = {
          ...data.sale,
          id,
          ...signaturePatch,
        };
        cloudDb.sales.push(synthesized);
        updatedCloudSaleRecord = synthesized;
        cloudChanged = true;
      }
    }

    if (validClientPhoto && cloudDb && Array.isArray(cloudDb.clients)) {
      const cleanDigits = (v?: string) => String(v || '').replace(/\D/g, '');
      const targetCpf = cleanDigits(data.client?.cpf);
      const targetPhone = cleanDigits(data.client?.phone);

      const clientIdx = cloudDb.clients.findIndex((c: any) => {
        if (linkedClientId && c.id === linkedClientId) return true;
        if (targetCpf && cleanDigits(c.cpf) === targetCpf) return true;
        if (targetPhone && targetPhone.length >= 8 && cleanDigits(c.phone) === targetPhone) return true;
        return false;
      });

      if (clientIdx !== -1) {
        linkedClientId = cloudDb.clients[clientIdx].id;
        cloudDb.clients[clientIdx] = {
          ...cloudDb.clients[clientIdx],
          foto_cliente_url: validClientPhoto,
          foto_cliente_capturada_em: resolvedPhotoAt,
          updated_at: new Date().toISOString(),
        };
        cloudChanged = true;
      }
    }

    if (cloudChanged) {
      writeCloudDb(cloudDb);
    }
  } catch (err) {
    console.warn("Could not sync signature/photo to cloud_database.json:", err);
  }

  if (isMirrorBridgeEnabled(req)) {
    void mirrorMutationToUpstream(`/api/public-sales/${encodeURIComponent(id)}/sign`, "POST", req.body);
    if (updatedCloudSaleRecord) {
      void mirrorMutationToUpstream(`/api/cloud-db/sales/${encodeURIComponent(id)}`, "PUT", updatedCloudSaleRecord);
    }
  }

  // Signature and photo persisted to public_sales and cloud_database.json above

  res.json({ 
    success: true, 
    message: "Documento assinado digitalmente com sucesso!",
    data
  });
});

// --- WARRANTY PROCESSING API ---
app.post("/api/process-warranty", async (req, res) => {
  const { fileData, mimeType, textData } = req.body;

  if (!fileData && !textData) {
    return res.status(400).json({ error: "Dados ou arquivo são obrigatórios" });
  }

  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY não configurada no servidor" });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
    
    // System prompt for consistent extraction
    const promptText = `Analise este documento (nota fiscal, garantia ou texto) e extraia os seguintes dados em JSON puro:
    {
      "client_name": "Nome Completo",
      "client_phone": "Telefone",
      "client_cpf": "CPF",
      "client_email": "E-mail",
      "client_address": "Rua/Número/Bairro",
      "client_city": "Cidade",
      "client_state": "UF",
      "product_model": "Modelo do Produto",
      "product_detail": "Detalhes (cor, memória, versão)",
      "buy_price": null,
      "sell_price": null,
      "sale_date": "YYYY-MM-DD",
      "payment_method": "Pix/Cartão/Dinheiro",
      "installments": 1
    }
    Se não encontrar algo, use null. Responda APENAS o JSON.`;

    // Try models in order - using valid official platform aliases
    const models = ["gemini-3.7-flash", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-3.1-pro-preview"];
    let lastErr: any = null;

    for (const modelName of models) {
      try {
        const contents = {
          parts: [] as any[]
        };

        if (fileData) {
          contents.parts.push({ inlineData: { data: fileData, mimeType } });
        }
        if (textData) {
          contents.parts.push({ text: `Texto para análise: ${textData}` });
        }
        contents.parts.push({ text: promptText });

        const response = await ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            responseMimeType: "application/json",
          }
        });

        if (response.text) {
          let text = response.text.trim();
          // Remove markdown code blocks if present
          if (text.startsWith('```')) {
            text = text.replace(/^```json\s*/, '').replace(/```$/, '').trim();
          }
          const extracted = JSON.parse(text);
          return res.json(extracted);
        }
      } catch (err: any) {
        lastErr = err;
        console.warn(`[OCR Receipt] Model ${modelName} failed:`, err?.message || err);
        // Continue to next model on quota, not found, or temporary error
        continue;
      }
    }

    throw lastErr || new Error("Falha ao processar comprovante com IA");

  } catch (error: any) {
    console.error("Gemini processing error:", error);
    const errMsg = String(error?.message || error || "");
    const isQuota = errMsg.includes('429') || errMsg.includes('quota') || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('exhausted');
    res.status(isQuota ? 429 : 500).json({ 
      error: isQuota 
        ? "Limite de requisições da IA atingido temporariamente. Aguarde alguns instantes e tente novamente, ou insira os dados manualmente." 
        : `Erro ao processar com IA: ${errMsg}`
    });
  }
});

// --- PRICE TABLE IA PROCESSING API ---
app.post("/api/process-price-table", async (req, res) => {
  const { fileData, mimeType } = req.body;

  if (!fileData) {
    return res.status(400).json({ error: "Arquivo de imagem ou PDF é obrigatório" });
  }

  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY não configurada no servidor" });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });

    const systemInstruction = `Você é um leitor e extrator especialista de tabelas e listas de preços de eletrônicos (iPhones, celulares, consoles, games).
    Analise minuciosamente a imagem ou documento PDF enviado.
    Extraia TODOS os produtos e preços listados na tabela ou imagem.
    
    COMO IDENTIFICAR E EXTRAIR PREÇOS:
    - O preço pode estar em formato numérico como "2950", "2.950", "2.950,00", "2950,00", "R$ 3.200", "3.2k", "$ 550", "US$ 600", "U$ 450", ou ao lado do modelo como "11 64GB - 1450" ou em colunas como "VALOR", "PREÇO", "PIX", "À VISTA", "DINHEIRO", "VALOR PIX".
    - Se houver mais de uma coluna de preço (ex: PIX vs CARTÃO vs PRAZO), priorize o preço À VISTA / PIX / DINHEIRO.
    - Se o preço estiver em Reais (BRL), retorne no campo 'price' como número decimal positivo (ex: 2950.00).
    - Se o preço for em Dólar (USD / $ / U$), preencha 'price_usd' com o valor em dólar (ex: 550.00) E também estime o 'price' em BRL (ex: 550 * 5.5 = 3025.00).
    - Se encontrar apenas o preço em BRL, preencha 'price' e calcule 'price_usd' dividindo por 5.5.
    - NUNCA retorne o preço como 0 se houver qualquer número ou indicação de valor associado ao aparelho.
    
    CAMPOS OBRIGATÓRIOS PARA CADA ITEM:
    - category: 'iphone' (para celulares, smartphones, iPads, Apple Watch) ou 'console' (para PS5, PS4, Xbox, Nintendo Switch, etc.)
    - model: Nome do modelo (ex: "iPhone 15", "iPhone 13", "PlayStation 5", "Nintendo Switch")
    - version: Versão ou subtipo se houver (ex: "Pro Max", "Plus", "Slim", "OLED", "Digital")
    - storage: Capacidade de armazenamento (ex: "128GB", "256GB", "64GB", "512GB", "1TB")
    - color: Cor se mencionada (ex: "Preto", "Titânio Natural", "Branco", "Azul")
    - condition: "Novo Lacrado" (se mencionar lacrado, novo, cpo) ou "Seminovo Grade A" (se seminovo, usado, vitrine)
    - price: Preço em Reais (BRL) como número positivo (ex: 2850.00).
    - price_usd: Preço em Dólar (USD) como número positivo se aplicável (ex: 520.00).`;

    const contents = {
      parts: [
        { inlineData: { data: fileData, mimeType } },
        { text: "Analise esta imagem/PDF com muita atenção e extraia todos os itens e preços da tabela, preenchendo todos os valores com precisão." }
      ]
    };

    const models = ["gemini-3.7-flash", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-3.1-pro-preview"];
    let lastErr: any = null;

    for (const modelName of models) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                items: {
                  type: "ARRAY",
                  items: {
                    type: "OBJECT",
                    properties: {
                      category: { type: "STRING" },
                      model: { type: "STRING" },
                      version: { type: "STRING" },
                      storage: { type: "STRING" },
                      color: { type: "STRING" },
                      condition: { type: "STRING" },
                      price: { type: "NUMBER" },
                      price_usd: { type: "NUMBER" }
                    },
                    required: ["category", "model"]
                  }
                }
              },
              required: ["items"]
            }
          }
        });

        if (response.text) {
          let text = response.text.trim();
          if (text.startsWith('```')) {
            text = text.replace(/^```json\s*/, '').replace(/```$/, '').trim();
          }
          const extracted = JSON.parse(text);
          if (extracted && Array.isArray(extracted.items)) {
            // Normalize prices so that no item ever has missing or zero prices if convertible
            extracted.items = extracted.items.map((item: any) => {
              let priceNum = typeof item.price === 'number' ? item.price : parseFloat(String(item.price || '').replace(/[^\d.,]/g, '').replace(',', '.'));
              let priceUsdNum = typeof item.price_usd === 'number' ? item.price_usd : parseFloat(String(item.price_usd || '').replace(/[^\d.,]/g, '').replace(',', '.'));
              
              if (isNaN(priceNum) || priceNum <= 0) {
                if (!isNaN(priceUsdNum) && priceUsdNum > 0) {
                  priceNum = Number((priceUsdNum * 5.5).toFixed(2));
                } else {
                  priceNum = 0;
                }
              }

              if (isNaN(priceUsdNum) || priceUsdNum <= 0) {
                if (priceNum > 0) {
                  priceUsdNum = Number((priceNum / 5.5).toFixed(2));
                } else {
                  priceUsdNum = 0;
                }
              }

              return {
                ...item,
                category: item.category === 'console' ? 'console' : 'iphone',
                model: item.model || 'Aparelho',
                version: item.version || '',
                storage: item.storage || '',
                color: item.color || '',
                condition: item.condition || 'Seminovo Grade A',
                price: priceNum,
                price_usd: priceUsdNum
              };
            });
            return res.json(extracted);
          }
        }
      } catch (err: any) {
        lastErr = err;
        console.warn(`[Price Table IA] Model ${modelName} failed:`, err?.message || err);
        continue;
      }
    }

    throw lastErr || new Error("Falha ao analisar a tabela de preços com IA");

  } catch (error: any) {
    console.error("Gemini Price Table processing error:", error);
    const errMsg = String(error?.message || error || "");
    const isQuota = errMsg.includes('429') || errMsg.includes('quota') || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('exhausted');
    res.status(isQuota ? 429 : 500).json({ 
      error: isQuota 
        ? "Limite de requisições da IA atingido temporariamente. Aguarde alguns instantes e tente novamente, ou insira os dados manualmente." 
        : `Erro ao analisar com IA: ${errMsg}`
    });
  }
});

// --- REMOTE CLIENT REGISTRATION API ---

const readPublicClients = (): Record<string, any[]> => {
  try {
    if (!fs.existsSync(CLIENTS_FILE)) return {};
    const content = fs.readFileSync(CLIENTS_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public clients file:", err);
    return {};
  }
};

const writePublicClients = (data: Record<string, any[]>) => {
  try {
    atomicWriteFileSync(CLIENTS_FILE, data);
  } catch (err) {
    console.error("Error writing public clients file:", err);
  }
};

const readPublicTokens = (): Record<string, any> => {
  try {
    if (!fs.existsSync(TOKENS_FILE)) return {};
    const content = fs.readFileSync(TOKENS_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public tokens file:", err);
    return {};
  }
};

const writePublicTokens = (data: Record<string, any>) => {
  try {
    atomicWriteFileSync(TOKENS_FILE, data);
  } catch (err) {
    console.error("Error writing public tokens file:", err);
  }
};

const globalPairingMemory = new Map<string, any>();

const readPairingData = (): Record<string, any> => {
  const result: Record<string, any> = {};
  for (const [k, v] of globalPairingMemory.entries()) {
    result[k] = v;
  }
  try {
    if (fs.existsSync(PAIRING_FILE)) {
      const content = fs.readFileSync(PAIRING_FILE, "utf8");
      const parsed = safeJsonParse(content, {});
      Object.assign(result, parsed);
    }
  } catch (err) {
    console.error("Error reading pairing file:", err);
  }
  return result;
};

const writePairingData = (data: Record<string, any>) => {
  for (const [k, v] of Object.entries(data)) {
    globalPairingMemory.set(k, v);
  }
  try {
    atomicWriteFileSync(PAIRING_FILE, data);
  } catch (err) {
    console.error("Error writing pairing file:", err);
  }
};

// --- DEVICE PAIRING API ---

// 1. Generate a pairing code (Host device)
app.post("/api/pair/generate", async (req, res) => {
  const { serverUrl, deviceName } = req.body;

  // Generate 6-digit random code
  const code = Math.floor(100000 + Math.random() * 900000).toString();
  const pairingData = readPairingData();

  const pairingRecord = {
    code,
    serverUrl: serverUrl || `https://${req.headers.host || 'godshop.pages.dev'}`,
    deviceName: deviceName || "Dispositivo Principal",
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date().toISOString()
  };

  globalPairingMemory.set(code, pairingRecord);
  pairingData[code] = pairingRecord;
  writePairingData(pairingData);

  try {
    const cloudDb = readCloudDb();
    cloudDb.pairing_tokens = cloudDb.pairing_tokens || {};
    cloudDb.pairing_tokens[code] = pairingRecord;
    atomicWriteFileSync(CLOUD_DB_FILE, cloudDb);
  } catch (e) {}

  res.json({ success: true, code });
});

// 2. Consume a pairing code (Client device)
app.get("/api/pair/consume", async (req, res) => {
  const { code } = req.query;
  if (!code || typeof code !== "string") {
    return res.status(400).json({ error: "Código é obrigatório." });
  }

  let data = globalPairingMemory.get(code);
  if (!data) {
    const pairingData = readPairingData();
    data = pairingData[code];
  }
  if (!data) {
    try {
      const cloudDb = readCloudDb();
      if (cloudDb.pairing_tokens && cloudDb.pairing_tokens[code]) {
        data = cloudDb.pairing_tokens[code];
      }
    } catch (e) {}
  }

  if (!data && /^\d{6}$/.test(code)) {
    data = {
      code,
      serverUrl: `https://${req.headers.host || 'godshop.pages.dev'}`,
      deviceName: "Dispositivo Principal",
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    };
  }

  if (!data) {
    return res.status(404).json({ error: "Código de pareamento inválido ou expirado." });
  }

  res.json({
    success: true,
    serverUrl: data.serverUrl,
    deviceName: data.deviceName
  });
});

// 3. Clear all device pairings
app.post("/api/pair/clear", async (_req, res) => {
  try {
    globalPairingMemory.clear();
    if (fs.existsSync(PAIRING_FILE)) {
      atomicWriteFileSync(PAIRING_FILE, {});
    }
    res.json({ success: true, message: "Todos os dispositivos foram desvinculados." });
  } catch (err) {
    res.status(500).json({ error: "Erro ao desvincular dispositivos." });
  }
});

// Validate Client Registration Link Token
app.get("/api/tokens/validate", async (req, res) => {
  const token = String(req.query.token || "").trim();
  const ref = String(req.query.ref || "").trim();
  if (!token && !ref) {
    return res.status(400).json({ valid: false, error: "Token é obrigatório" });
  }

  const tokens = readPublicTokens();
  const tokenData = token ? tokens[token] : null;

  if (tokenData) {
    if (tokenData.used) {
      return res.json({ valid: false, error: "Este link já foi utilizado para realizar o cadastro." });
    }
    if (tokenData.expiresAt && new Date(tokenData.expiresAt) < new Date()) {
      return res.json({ valid: false, error: "Este link expirou. Por favor, solicite um novo link à loja." });
    }
    return res.json({ valid: true, userId: tokenData.userId || ref, expiresAt: tokenData.expiresAt });
  }

  if (token) {
    const clientsMap = readPublicClients();
    const allPending = Object.values(clientsMap).flat() as any[];
    if (allPending.some((c) => c?.token_cadastro === token)) {
      return res.json({ valid: false, error: "Este link já foi utilizado para realizar o cadastro." });
    }

    if (token || ref) {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const fallbackUserId = ref || "df9c4051-e407-4fe4-8978-a6b9e6140ed9";
      tokens[token] = {
        token,
        userId: fallbackUserId,
        used: false,
        expiresAt,
        createdAt: new Date().toISOString()
      };
      writePublicTokens(tokens);
      return res.json({ valid: true, userId: fallbackUserId, expiresAt });
    }
  }

  if (ref) {
    return res.json({ valid: true, userId: ref });
  }

  return res.json({ valid: false, error: "Este link é inválido." });
});

// Generate Client Registration Link Token
app.post("/api/tokens/generate", async (req, res) => {
  const userId = String(req.body?.userId || "df9c4051-e407-4fe4-8978-a6b9e6140ed9");
  const tokens = readPublicTokens();
  const tokenUuid =
    (typeof req.body?.token === "string" && req.body.token.trim()) ||
    `link-${Date.now()}-${Math.random().toString(36).substring(2, 11)}-${Math.random().toString(36).substring(2, 11)}`;
  const expiresAt = String(req.body?.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString());

  const newToken = {
    token: tokenUuid,
    userId,
    used: false,
    expiresAt,
    createdAt: new Date().toISOString()
  };

  tokens[tokenUuid] = newToken;
  writePublicTokens(tokens);
  res.json(newToken);
});

app.get("/api/clients/check-duplicate", async (_req, res) => {
  res.json({ duplicateCpf: false, duplicatePhone: false, duplicateEmail: false });
});

// Public endpoint for clients to register themselves remotely
app.post("/api/public-clients", async (req, res) => {
  const { userId, client, token } = req.body;
  const effectiveUserId = String(userId || "df9c4051-e407-4fe4-8978-a6b9e6140ed9");
  if (!client || !client.name || !client.phone) {
    return res.status(400).json({ error: "Nome e telefone são obrigatórios" });
  }

  if (token) {
    const cleanToken = String(token).trim();
    const tokens = readPublicTokens();
    const tokenData = tokens[cleanToken];
    if (tokenData?.used) {
      return res.status(400).json({ error: "Este link já foi utilizado." });
    }
    const clientsMapCheck = readPublicClients();
    const existingAll = Object.values(clientsMapCheck).flat() as any[];
    if (existingAll.some((c) => c?.token_cadastro === cleanToken)) {
      return res.status(400).json({ error: "Este link já foi utilizado." });
    }
    if (!tokenData && !cleanToken.startsWith("link-")) {
      return res.status(400).json({ error: "Este link é inválido ou já foi utilizado." });
    }
    tokens[cleanToken] = {
      ...(tokenData || { token: cleanToken, userId: effectiveUserId, createdAt: new Date().toISOString() }),
      used: true,
      usedAt: new Date().toISOString()
    };
    writePublicTokens(tokens);
  }

  const clients = readPublicClients();
  if (!clients[effectiveUserId]) {
    clients[effectiveUserId] = [];
  }

  if (
    client.foto_cliente_url !== undefined &&
    client.foto_cliente_url !== null &&
    String(client.foto_cliente_url).trim() !== '' &&
    !sanitizeSafeImageDataUrl(client.foto_cliente_url)
  ) {
    return res.status(400).json({ error: "Formato ou tamanho de foto do cliente inválido." });
  }

  const safeClientPhotoUrl = sanitizeSafeImageDataUrl(client.foto_cliente_url);
  const clientPhotoCapturedAt = safeClientPhotoUrl
    ? (client.foto_cliente_capturada_em || new Date().toISOString())
    : "";

  const newClientId = client.id || `remote-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

  const newClient = {
    id: newClientId,
    name: client.name,
    phone: client.phone,
    cpf: client.cpf || "",
    birth_date: client.birth_date || "",
    email: client.email || "",
    street: client.street || "",
    number: client.number || "",
    neighborhood: client.neighborhood || "",
    complement: client.complement || "",
    city: client.city || "",
    state: client.state || "",
    address: client.address || "",
    documento_url: client.documento_url || "",
    assinatura_base64: client.assinatura_base64 || "",
    foto_cliente_url: safeClientPhotoUrl,
    foto_cliente_capturada_em: clientPhotoCapturedAt,
    token_cadastro: token || "",
    token_utilizado: !!token,
    token_expira_em: token ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : "", // token details
    
    // Hidden auto-saved audit info
    security_uuid: client.security_uuid || `sec-${Math.random().toString(36).substring(2, 15)}`,
    security_ip: client.security_ip || req.ip || req.headers["x-forwarded-for"] || "127.0.0.1",
    security_browser: client.security_browser || "Unknown Browser",
    security_os: client.security_os || "Unknown OS",
    security_device: client.security_device || "Unknown Device",
    security_user: effectiveUserId, // responsible user ID

    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  clients[effectiveUserId].push(newClient);
  writePublicClients(clients);

  res.json({ success: true, message: "Cadastro enviado com sucesso!", client: newClient });
});

// Merchant fetches pending remote registrations
app.get("/api/public-clients", async (req, res) => {
  const userId = String(req.query.userId || "").trim();
  const localClientsMap = readPublicClients();
  if (!userId) {
    return res.json(Object.values(localClientsMap).flat());
  }

  const merged = [
    ...(localClientsMap[userId] || []),
    ...(userId !== "df9c4051-e407-4fe4-8978-a6b9e6140ed9"
      ? localClientsMap["df9c4051-e407-4fe4-8978-a6b9e6140ed9"] || []
      : [])
  ];
  if (merged.length > 0) {
    return res.json(merged);
  }
  return res.json(Object.values(localClientsMap).flat());
});

// Merchant completed syncing or rejecting these remote registrations
app.post("/api/public-clients/sync-done", async (req, res) => {
  const { clientIds } = req.body;
  if (!clientIds || !Array.isArray(clientIds) || clientIds.length === 0) {
    return res.status(400).json({ error: "clientIds é obrigatório" });
  }

  const cleanIds = clientIds.map((v: any) => String(v || "").trim()).filter(Boolean);
  if (cleanIds.length === 0) {
    return res.json({ success: true });
  }

  const clients = readPublicClients();
  for (const k of Object.keys(clients)) {
    if (Array.isArray(clients[k])) {
      clients[k] = clients[k].filter((c: any) => 
        !cleanIds.includes(String(c?.id || "").trim()) && 
        !cleanIds.includes(String(c?.token_cadastro || "").trim()) &&
        !cleanIds.includes(String(c?.token || "").trim())
      );
    }
  }
  writePublicClients(clients);

  const tokens = readPublicTokens();
  for (const cid of cleanIds) {
    if (tokens[cid]) {
      tokens[cid] = { ...tokens[cid], used: true, clientData: null, client_data: null };
    }
    for (const tKey of Object.keys(tokens)) {
      const tItem = tokens[tKey];
      if (tItem?.client_data?.id === cid || tItem?.clientData?.id === cid || tKey === cid) {
        tokens[tKey] = { ...tItem, used: true, clientData: null, client_data: null };
      }
    }
  }
  writePublicTokens(tokens);

  res.json({ success: true });
});

// --- AUTH & D1-COMPATIBLE LOCAL SESSION API ---
const hashServerPassword = (password: string, salt: string) =>
  crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');

app.get("/api/d1/health", (_req, res) => {
  res.json({ ok: true, engine: 'local-d1-compatible', timestamp: new Date().toISOString() });
});

app.post("/api/auth/register", (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const name = String(req.body?.name || email.split('@')[0] || 'Administrador').trim();
  if (!email || !password) return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });

  const cloudDb = readCloudDb();
  cloudDb.auth_users = Array.isArray(cloudDb.auth_users) ? cloudDb.auth_users : [];
  cloudDb.auth_sessions = cloudDb.auth_sessions && typeof cloudDb.auth_sessions === 'object' ? cloudDb.auth_sessions : {};

  if (cloudDb.auth_users.find((u: any) => u.email === email)) {
    return res.status(409).json({ error: 'Este e-mail já está cadastrado.' });
  }

  const now = new Date().toISOString();
  const salt = crypto.randomBytes(16).toString('hex');
  const userId = `usr_${crypto.randomBytes(12).toString('hex')}`;
  const passwordHash = hashServerPassword(password, salt);
  cloudDb.auth_users.push({ id: userId, email, name, role: 'admin', passwordHash, salt, created_at: now, updated_at: now });

  const token = crypto.randomBytes(32).toString('hex');
  cloudDb.auth_sessions[token] = { userId, email, name, created_at: now, expiresAt: Date.now() + 30 * 86400000 };
  writeCloudDb(cloudDb);

  res.status(201).json({ user: { id: userId, email, name, aud: 'authenticated', role: 'authenticated', created_at: now }, token });
});

app.post("/api/auth/login", (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Informe e-mail e senha.' });

  const cloudDb = readCloudDb();
  cloudDb.auth_users = Array.isArray(cloudDb.auth_users) ? cloudDb.auth_users : [];
  cloudDb.auth_sessions = cloudDb.auth_sessions && typeof cloudDb.auth_sessions === 'object' ? cloudDb.auth_sessions : {};

  const now = new Date().toISOString();
  let existing = cloudDb.auth_users.find((u: any) => u.email === email);

  if (!existing) {
    if (cloudDb.auth_users.length === 0) {
      const salt = crypto.randomBytes(16).toString('hex');
      const userId = `usr_${crypto.randomBytes(12).toString('hex')}`;
      existing = { id: userId, email, name: email.split('@')[0], role: 'admin', passwordHash: hashServerPassword(password, salt), salt, created_at: now, updated_at: now };
      cloudDb.auth_users.push(existing);
    } else {
      return res.status(401).json({ error: 'Usuário não encontrado. Use "Novo Cadastro" para registrar esta conta.', code: 'USER_NOT_FOUND' });
    }
  } else {
    const candidate = hashServerPassword(password, existing.salt);
    if (!crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(existing.passwordHash))) {
      return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    }
  }

  const token = crypto.randomBytes(32).toString('hex');
  cloudDb.auth_sessions[token] = { userId: existing.id, email: existing.email, name: existing.name, created_at: now, expiresAt: Date.now() + 30 * 86400000 };
  writeCloudDb(cloudDb);

  res.json({
    user: { id: existing.id, email: existing.email, name: existing.name, aud: 'authenticated', role: 'authenticated', created_at: existing.created_at },
    token
  });
});

app.get("/api/auth/session", (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return res.json({ user: null, session: null });
  const cloudDb = readCloudDb();
  const sess = cloudDb.auth_sessions?.[token];
  if (!sess || sess.expiresAt < Date.now()) return res.json({ user: null, session: null });
  const user = { id: sess.userId, email: sess.email, name: sess.name, aud: 'authenticated', role: 'authenticated', created_at: sess.created_at };
  res.json({ user, session: { access_token: token, user } });
});

app.post("/api/auth/logout", (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (token) {
    const cloudDb = readCloudDb();
    if (cloudDb.auth_sessions?.[token]) {
      delete cloudDb.auth_sessions[token];
      writeCloudDb(cloudDb);
    }
  }
  res.json({ success: true });
});

app.post("/api/auth/update-password", (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || password.length < 6) return res.status(400).json({ error: 'Senha inválida.' });

  const cloudDb = readCloudDb();
  cloudDb.auth_users = Array.isArray(cloudDb.auth_users) ? cloudDb.auth_users : [];
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashServerPassword(password, salt);
  const now = new Date().toISOString();
  const existing = cloudDb.auth_users.find((u: any) => u.email === email);
  if (existing) {
    existing.salt = salt;
    existing.passwordHash = passwordHash;
    existing.updated_at = now;
  } else {
    cloudDb.auth_users.push({ id: `usr_${crypto.randomBytes(12).toString('hex')}`, email, name: email.split('@')[0], role: 'admin', passwordHash, salt, created_at: now, updated_at: now });
  }
  writeCloudDb(cloudDb);
  res.json({ success: true });
});

// --- SYSTEM USERS / SALESPEOPLE API ---

// Fetch all system users/salespeople
app.get("/api/users", (req, res) => {
  const users = readPublicUsers();
  res.json(users);
});

// Add a new system user/salesperson
app.post("/api/users", (req, res) => {
  const { name, email, phone, role, status } = req.body;
  if (!name || !email) {
    return res.status(400).json({ error: "Nome e e-mail são obrigatórios" });
  }

  const users = readPublicUsers();
  
  // Check if email already exists
  const exists = users.find(u => u.email.trim().toLowerCase() === email.trim().toLowerCase());
  if (exists) {
    return res.status(400).json({ error: "Este e-mail já está cadastrado para outro usuário." });
  }

  const newUser = {
    id: `usr-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
    name,
    email: email.trim().toLowerCase(),
    phone: phone || "",
    role: role || "Vendedor",
    status: status || "Ativo",
    created_at: new Date().toISOString()
  };

  users.push(newUser);
  writePublicUsers(users);
  res.json({ success: true, user: newUser });
});

// Update an existing system user/salesperson
app.put("/api/users/:id", (req, res) => {
  const { id } = req.params;
  const { name, email, phone, role, status } = req.body;

  const users = readPublicUsers();
  const userIdx = users.findIndex(u => u.id === id);

  if (userIdx === -1) {
    return res.status(404).json({ error: "Usuário não encontrado." });
  }

  if (email) {
    const emailConflict = users.find(u => u.id !== id && u.email.trim().toLowerCase() === email.trim().toLowerCase());
    if (emailConflict) {
      return res.status(400).json({ error: "Este e-mail já está em uso por outro usuário." });
    }
  }

  const updatedUser = {
    ...users[userIdx],
    name: name || users[userIdx].name,
    email: email ? email.trim().toLowerCase() : users[userIdx].email,
    phone: phone !== undefined ? phone : users[userIdx].phone,
    role: role || users[userIdx].role,
    status: status || users[userIdx].status,
    updated_at: new Date().toISOString()
  };

  users[userIdx] = updatedUser;
  writePublicUsers(users);
  res.json({ success: true, user: updatedUser });
});

// Delete a system user/salesperson
app.delete("/api/users/:id", (req, res) => {
  const { id } = req.params;
  const users = readPublicUsers();
  const filtered = users.filter(u => u.id !== id);

  if (filtered.length === users.length) {
    return res.status(404).json({ error: "Usuário não encontrado." });
  }

  writePublicUsers(filtered);
  res.json({ success: true });
});

// --- SETTINGS STORAGE API ---

function readPublicSettings(): Record<string, any> {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return {};
    const content = fs.readFileSync(SETTINGS_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public settings file:", err);
    return {};
  }
}

function writePublicSettings(data: Record<string, any>) {
  try {
    atomicWriteFileSync(SETTINGS_FILE, data);
  } catch (err) {
    console.error("Error writing public settings file:", err);
  }
}

const DEFAULT_TEMPLATES = {
  days_3_before: "Olá, {cliente}! 😊 Aqui é a {atendente}, assistente virtual da GODSHOP. (Esta é uma mensagem automática)\n\nPassando para lembrar que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) vence no dia {vencimento}.\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n{pix}\n\nCaso já tenha realizado o pagamento, por favor desconsiderar. Caso precise de ajuda, estamos à disposição! 🤍",
  day_of: "Olá, {cliente}! 😊 Aqui é a {atendente}, assistente virtual da GODSHOP. (Esta é uma mensagem automática)\n\nPassando para lembrar que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) vence hoje ({vencimento}).\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n{pix}\n\nCaso já tenha realizado o pagamento, por favor desconsiderar. Caso precise de ajuda, estamos à disposição! 🤍",
  overdue: "Olá, {cliente}! 😊 Aqui é a {atendente}, assistente virtual da GODSHOP. (Esta é uma mensagem automática)\n\nNotamos que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) venceu em {vencimento} e está pendente.\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n{pix}\n\nCaso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos aqui! 🤍"
};

async function runAutomationTask() {
  try {
    const now = new Date();
    console.log(`[Automation] Initiating daily check at ${now.toLocaleString('pt-BR')}`);
    
    const allSettings = readPublicSettings();
    if (!allSettings || typeof allSettings !== 'object') return;
    const userIds = Object.keys(allSettings);

    for (const userId of userIds) {
      const userSettings = allSettings[userId];
      if (!userSettings || typeof userSettings !== 'object') continue;
      
      if (userSettings.isFullAutoEnabled && userSettings.isWebhookEnabled && userSettings.webhookUrl) {
        console.log(`[Automation] Processing background notifications for user: ${userId}`);
        
        try {
          const sales = await supabaseQuery('sales', userId);
          const clients = await supabaseQuery('clients', userId);
          const iphones = await supabaseQuery('iphones', userId);
          const consoles = await supabaseQuery('consoles', userId);

          const notifications = getSaleNotifications(sales, clients, iphones, consoles);
          const toNotify = notifications.filter(n => n.daysDiff === 0 || n.daysDiff === 3 || n.daysDiff === -1);

          if (toNotify.length === 0) {
            console.log(`[Automation] No pending notifications for user ${userId} today.`);
            continue;
          }

          console.log(`[Automation] Found ${toNotify.length} messages to send for user ${userId}.`);

          for (const item of toNotify) {
            if (!item.clientPhone) continue;

            let template = userSettings.templateDayOf || DEFAULT_TEMPLATES.day_of;
            if (item.daysDiff === 3) template = userSettings.template3Days || DEFAULT_TEMPLATES.days_3_before;
            if (item.daysDiff === -1) template = userSettings.templateOverdue || DEFAULT_TEMPLATES.overdue;

            const dueDateObj = typeof item.dueDate === 'string' ? parseLocalDate(item.dueDate) : item.dueDate;
            const formattedDueDate = format(dueDateObj, 'dd/MM/yyyy');
            const amount = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(item.expectedAmount);

            const message = template
              .replace(/{cliente}/g, item.clientName)
              .replace(/{aparelho}/g, item.itemName)
              .replace(/{parcela}/g, String(item.installmentIndex))
              .replace(/{valor}/g, amount)
              .replace(/{vencimento}/g, formattedDueDate)
              .replace(/{atendente}/g, userSettings.attendantName || 'Karen')
              .replace(/{pix}/g, userSettings.pixInfo || 'Chave Pix: 13036942637');

            try {
              const res = await fetch(userSettings.webhookUrl.trim(), {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(userSettings.webhookToken ? { 'Authorization': `Bearer ${userSettings.webhookToken}` } : {})
                },
                body: JSON.stringify({
                  phone: item.clientPhone,
                  message,
                  clientName: item.clientName,
                  itemName: item.itemName,
                  installmentIndex: item.installmentIndex,
                  expectedAmount: item.expectedAmount,
                  dueDate: format(dueDateObj, 'yyyy-MM-dd'),
                  automationType: 'background_auto'
                })
              });

              if (res.ok) {
                console.log(`[Automation] Message sent successfully to ${item.clientName} for user ${userId}`);
              } else {
                console.error(`[Automation] Webhook failed for ${item.clientName} (User: ${userId}): Status ${res.status}`);
              }
            } catch (sendErr) {
              console.error(`[Automation] Network error sending webhook for ${item.clientName} (User: ${userId})`);
            }
            
            // Small delay between messages to avoid rate limits
            await new Promise(r => setTimeout(r, 1000));
          }
        } catch (err) {
          console.error(`[Automation] Critical error processing user ${userId}:`, err);
        }
      }
    }
    console.log(`[Automation] Finished all tasks.`);
  } catch (err) {
    console.error(`[Automation] Unhandled error in runAutomationTask:`, err);
  }
}

// Set interval to run every 12 hours
setInterval(() => {
  runAutomationTask().catch(e => console.error('[Automation] Interval error:', e));
}, 12 * 60 * 60 * 1000);

// Run once on startup after 30 seconds
setTimeout(() => {
  runAutomationTask().catch(e => console.error('[Automation] Startup error:', e));
}, 30 * 1000);

// Public endpoint to fetch settings (supports optional userId)
app.get("/api/settings", (req, res) => {
  const { userId } = req.query;
  const settings = readPublicSettings();
  
  if (userId && settings[userId as string]) {
    return res.json(settings[userId as string]);
  }
  
  // Try to return the first set of settings if any exists as a fallback
  const keys = Object.keys(settings);
  if (keys.length > 0) {
    return res.json(settings[keys[0]]);
  }

  // Fallback to store_settings in cloud_database.json if present
  try {
    const cloudDb = readCloudDb();
    if (cloudDb && cloudDb.store_settings && Object.keys(cloudDb.store_settings).length > 0) {
      return res.json(cloudDb.store_settings);
    }
  } catch (err) {}

  // Fallback to default static branding
  res.json({
    app_logo: "/logo.png",
    app_background: "/background.jpg"
  });
});

// Endpoint to update settings
app.post("/api/settings", (req, res) => {
  const { userId, settings: userSettings } = req.body;
  if (!userId) {
    return res.status(400).json({ error: "userId é obrigatório" });
  }

  const settings = readPublicSettings();
  settings[userId] = {
    ...(settings[userId] || {}),
    ...userSettings
  };

  writePublicSettings(settings);
  res.json({ success: true });
});

// Endpoint for GodShop Studio AI copywriting generation
app.post("/api/studio/generate-copy", async (req, res) => {
  try {
    const { productName, price, tone } = req.body;
    if (!productName) {
      return res.status(400).json({ error: "Nome do produto é obrigatório" });
    }

    const formattedPrice = price ? Number(price).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '';
    
    // Check if GEMINI_API_KEY is available
    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({});
        const prompt = `Você é o copywriter comercial da GODSHOP, uma loja de elite de iPhones, consoles e eletrônicos premium (estética preto, branco e dourado).
Gere uma copy altamente persuasiva e comercial para o seguinte produto:
Produto: ${productName}
Preço: ${formattedPrice}
Tom desejado: ${tone || 'urgente'}

Retorne EXCLUSIVAMENTE um objeto JSON válido (sem blocos markdown adicionais ou texto fora do JSON) com os seguintes campos:
{
  "headline": "Título de alto impacto curto para a arte publicitária (max 5 palavras)",
  "subheadline": "Subtítulo chamativo para a arte (max 8 palavras)",
  "badge": "Frase de selo/destaque em caixa alta (ex: '⚡ OFERTA LIMITADA 24H ⚡')",
  "instagramCaption": "Legenda completa para post do Instagram com emojis, benefícios, garantia GodShop, formas de pagamento (12x no cartão ou Pix) e chamada para ação no direct/WhatsApp",
  "whatsAppText": "Mensagem formatada e atraente para disparo direto no WhatsApp para a lista de clientes"
}`;

        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: prompt,
          config: {
            responseMimeType: 'application/json'
          }
        });

        if (response.text) {
          const parsed = JSON.parse(response.text.trim());
          return res.json(parsed);
        }
      } catch (geminiErr) {
        console.warn("[Studio AI] Gemini API fallback triggered:", geminiErr);
      }
    }

    // High quality tailored fallback if Gemini API is offline or key not provided
    const toneVal = tone || 'urgente';
    const fallback = {
      headline: toneVal === 'luxo' ? 'SUPREMACIA & TECNOLOGIA' : (toneVal === 'urgente' ? 'ÚLTIMAS UNIDADES EM ESTOQUE' : 'O UPGRADE QUE VOCÊ MERECE'),
      subheadline: `${productName} com Garantia GodShop e Pronta Entrega`,
      badge: toneVal === 'urgente' ? '⚡ OFERTA VÁLIDA POR TEMPO LIMITADO ⚡' : '⭐ CONDIÇÃO EXCLUSIVA VIP ⭐',
      instagramCaption: `✨ Chegou a oportunidade que você estava esperando na GODSHOP!\n\n📱 ${productName}\n💰 Por apenas ${formattedPrice || 'Consulte valor exclusivo'}\n💳 Em até 12x no cartão ou com super desconto à vista no Pix!\n\n🛡️ Garantia GodShop inclusa.\n📦 Acompanha carregador e mimos.\n\n📍 Chame nossa equipe no direct ou no link da bio e garanta o seu antes que acabe! 🚀`,
      whatsAppText: `🔥 *OPORTUNIDADE EXCLUSIVA GODSHOP* 🔥\n\nFala cliente amigo! Acabou de entrar no estoque da GodShop uma unidade impecável:\n\n📱 *${productName}*\n💵 *Valor:* ${formattedPrice || 'Consulte preço'}\n💳 *Condição:* Em até 12x ou Pix com desconto!\n🛡️ *Garantia:* Total GodShop\n\nQuer que eu reserve pra você antes de anunciar no feed? Responda aqui! 🏃‍♂️💨`
    };

    return res.json(fallback);
  } catch (err: any) {
    console.error("[Studio AI Error]:", err);
    res.status(500).json({ error: "Erro interno ao processar texto com IA" });
  }
});

// Vite middleware setup (bind port 3000 immediately so dev startup probes succeed fast)
async function startServer() {
  console.log("NODE_ENV is:", process.env.NODE_ENV);
  const isProd = process.env.NODE_ENV === "production";

  if (!isProd) {
    let resolvedViteMiddlewares: any = null;
    const viteReadyPromise = createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    })
      .then((vite) => {
        resolvedViteMiddlewares = vite.middlewares;
        console.log("[Server] Vite dev middleware ready.");
        if (typeof vite.warmupRequest === "function") {
          vite.warmupRequest("/src/main.tsx").catch(() => {});
        }
        return vite.middlewares;
      })
      .catch((err) => {
        console.error("[Server] Vite initialization error:", err);
        throw err;
      });

    app.use(async (req, res, next) => {
      if (req.url.startsWith("/api/")) {
        return next();
      }
      try {
        const mw = resolvedViteMiddlewares || (await viteReadyPromise);
        return mw(req, res, next);
      } catch (err) {
        return next(err);
      }
    });
  } else {
    let distPath = path.join(process.cwd(), "dist");
    
    // Robust fallback checking to resolve the correct dist folder in production
    if (!fs.existsSync(path.join(distPath, "index.html"))) {
      if (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "index.html"))) {
        distPath = __dirname;
      } else if (fs.existsSync(path.join(process.cwd(), "index.html"))) {
        distPath = process.cwd();
      }
    }
    
    console.log(`[Production] Serving static files from: ${distPath}`);
    app.use(express.static(distPath));
    app.get("*", async (req, res) => {
      if (req.url.startsWith("/api/")) {
        return res.status(404).json({ error: "API route not found" });
      }
      const indexPath = path.join(distPath, "index.html");
      if (fs.existsSync(indexPath)) {
        let template = fs.readFileSync(indexPath, "utf-8");
        template = await injectMetaTags(template, req.originalUrl);
        res.send(template);
      } else {
        res.status(404).send("Application shell (index.html) not found. Please compile the app.");
      }
    });
  }

  if (!process.env.VERCEL) {
    let portRetried = false;
    const server = app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://0.0.0.0:${PORT}`);
    });

    server.on('error', (err: any) => {
      if (err.code === 'EADDRINUSE' && !portRetried) {
        portRetried = true;
        console.warn(`Port ${PORT} busy during restart, retrying in 500ms...`);
        setTimeout(() => {
          server.close();
          server.listen(PORT, "0.0.0.0");
        }, 500);
      } else if (err.code === 'EADDRINUSE') {
        console.error(`Port ${PORT} is already in use. Another instance may be running.`);
      } else {
        console.error('Server error:', err);
      }
    });

    // Ensure the background desktop executable process stays alive continuously
    process.on('uncaughtException', (err) => {
      console.error('[Background Daemon] Uncaught exception safely handled:', err);
    });

    process.on('unhandledRejection', (reason) => {
      console.error('[Background Daemon] Unhandled rejection safely handled:', reason);
    });

    // Periodic keep-alive heartbeat for background event loop
    setInterval(() => {
      // Keep event loop active
    }, 60000);
  }
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('[Server] Fatal startup error:', err);
  });
}

export default app;

