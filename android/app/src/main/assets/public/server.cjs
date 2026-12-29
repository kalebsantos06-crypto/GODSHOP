var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// server.ts
var server_exports = {};
__export(server_exports, {
  default: () => server_default
});
module.exports = __toCommonJS(server_exports);
var import_config = require("dotenv/config");
var import_express = __toESM(require("express"));
var import_path = __toESM(require("path"));
var import_fs = __toESM(require("fs"));
var import_crypto = __toESM(require("crypto"));
var import_vite = require("vite");
var import_genai = require("@google/genai");
var import_date_fns2 = require("date-fns");

// src/lib/dateUtils.ts
var import_date_fns = require("date-fns");

// src/services/smartCache.ts
var MAX_PARSED_LOCAL_ENTRIES = 120;
var parsedLocalCache = /* @__PURE__ */ new Map();
var queryCache = /* @__PURE__ */ new Map();
function pruneOldest(map, maxEntries) {
  if (map.size <= maxEntries) return;
  let oldestKey;
  let oldestTs = Infinity;
  for (const [k, v] of map.entries()) {
    const ts = v.lastAccess ?? v.cachedAt ?? 0;
    if (ts < oldestTs) {
      oldestTs = ts;
      oldestKey = k;
    }
  }
  if (oldestKey !== void 0) {
    map.delete(oldestKey);
  }
}
function getCachedLocalJson(key, fallback) {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return fallback;
  }
  try {
    const raw = localStorage.getItem(key);
    const existing = parsedLocalCache.get(key);
    if (existing && existing.raw === raw) {
      existing.lastAccess = Date.now();
      return existing.parsed ?? fallback;
    }
    if (raw === null || raw === "") {
      parsedLocalCache.set(key, { raw, parsed: fallback, lastAccess: Date.now() });
      pruneOldest(parsedLocalCache, MAX_PARSED_LOCAL_ENTRIES);
      return fallback;
    }
    const parsed = JSON.parse(raw);
    parsedLocalCache.set(key, { raw, parsed, lastAccess: Date.now() });
    pruneOldest(parsedLocalCache, MAX_PARSED_LOCAL_ENTRIES);
    return parsed;
  } catch {
    return fallback;
  }
}
function invalidateReadCache(tableOrPrefix) {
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
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key) {
      parsedLocalCache.delete(e.key);
      if (e.key.startsWith("db_fallback_")) {
        const table = e.key.replace("db_fallback_", "");
        invalidateReadCache(table);
      }
    } else {
      parsedLocalCache.clear();
      queryCache.clear();
    }
  });
}

// src/lib/dateUtils.ts
function parseLocalDate(dateStr) {
  if (!dateStr || typeof dateStr !== "string" || dateStr === "[truncated]") {
    return /* @__PURE__ */ new Date();
  }
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1;
    const day = parseInt(match[3], 10);
    const constructed = new Date(year, month, day, 12, 0, 0);
    if (!isNaN(constructed.getTime())) {
      return constructed;
    }
  }
  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) {
    return /* @__PURE__ */ new Date();
  }
  return parsed;
}
function toCents(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}
function fromCents(cents) {
  if (!Number.isFinite(cents)) return 0;
  return Number((cents / 100).toFixed(2));
}
function distributeCents(totalCents, count) {
  const safeCount = Math.max(1, Math.round(Number(count) || 1));
  const safeTotalCents = Math.max(0, Math.round(Number(totalCents) || 0));
  const baseCents = Math.floor(safeTotalCents / safeCount);
  const remainder = safeTotalCents % safeCount;
  const result = [];
  for (let i = 0; i < safeCount; i++) {
    const extra = i >= safeCount - remainder ? 1 : 0;
    result.push(baseCents + extra);
  }
  return result;
}
function getInstallmentDate(sale, index) {
  if (!sale) return /* @__PURE__ */ new Date();
  const safeIndex = Math.max(1, Math.round(Number(index) || 1));
  const hasFirstDate = Boolean(
    sale.first_installment_date && String(sale.first_installment_date).trim() !== ""
  );
  const baseDateStr = hasFirstDate ? sale.first_installment_date : sale.sale_date;
  const baseDate = parseLocalDate(baseDateStr);
  const multiplier = hasFirstDate ? safeIndex - 1 : safeIndex;
  const freq = (sale.installment_frequency || "Mensal").toString().trim().toLowerCase();
  if (freq.startsWith("seman")) {
    return (0, import_date_fns.addDays)(baseDate, multiplier * 7);
  } else if (freq.startsWith("quinzen")) {
    return (0, import_date_fns.addDays)(baseDate, multiplier * 15);
  } else {
    return (0, import_date_fns.addMonths)(baseDate, multiplier);
  }
}
function extractCustomPaymentAmount(val) {
  if (val && typeof val === "object") {
    if (val.paid === false) return 0;
    return Number(val.amount) || 0;
  }
  return Number(val) || 0;
}
function parsePaymentsMap(raw) {
  const out = {};
  if (!raw) return out;
  let obj = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return out;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return out;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const idx = Number(k);
    if (!Number.isFinite(idx) || idx < 1) continue;
    const amtCents = Math.max(0, toCents(extractCustomPaymentAmount(v)));
    out[idx] = fromCents(amtCents);
  }
  return out;
}
function getEffectiveSnapshotsList(snapshotsList) {
  if (Array.isArray(snapshotsList)) return snapshotsList;
  if (typeof window === "undefined") return [];
  return getCachedLocalJson("db_fallback_collection_snapshots", []);
}
function getCalculatedInstallments(sale, customPayments, snapshotsList) {
  if (!sale) return [];
  const sellPriceCents = toCents(sale.sell_price || 0);
  const downPaymentCents = toCents(sale.down_payment || 0);
  const totalCents = Math.max(0, sellPriceCents - downPaymentCents);
  const baseInstCount = Math.max(1, Math.round(Number(sale.installments) || 1));
  const baseDistributionCents = distributeCents(totalCents, baseInstCount);
  let paymentsMap = {};
  if (customPayments !== void 0) {
    paymentsMap = parsePaymentsMap(customPayments);
  } else {
    const recordMap = parsePaymentsMap(sale.custom_payments);
    const hasRecordKeys = Object.keys(recordMap).length > 0;
    const recordPaidCount = Object.values(recordMap).filter((v) => toCents(v) > 0).length;
    const cachedRaw = typeof window !== "undefined" && sale.id ? getCachedLocalJson(`inst_payments_${sale.id}`, null) : null;
    const cachedMap = parsePaymentsMap(cachedRaw);
    const hasCachedKeys = Object.keys(cachedMap).length > 0;
    const cachedPaidCount = Object.values(cachedMap).filter((v) => toCents(v) > 0).length;
    const declaredPaidCount = Math.max(0, Math.round(Number(sale.installments_paid) || 0));
    if (hasRecordKeys && (recordPaidCount > 0 || !hasCachedKeys || cachedPaidCount === 0 && declaredPaidCount === 0)) {
      paymentsMap = { ...recordMap };
    } else if (hasCachedKeys && (cachedPaidCount > 0 || !hasRecordKeys)) {
      paymentsMap = { ...cachedMap };
    } else if (hasRecordKeys) {
      paymentsMap = { ...recordMap };
    }
    if (sale.id) {
      const effectiveSnapshots = getEffectiveSnapshotsList(snapshotsList);
      for (const snap of effectiveSnapshots) {
        if (!snap || snap.sale_id !== sale.id) continue;
        if (snap.frozen && snap.frozen_reason === "payment_confirmed") {
          const snapIdx = Math.round(Number(snap.installment_index) || 0);
          if (snapIdx >= 1 && toCents(paymentsMap[snapIdx] || 0) <= 0) {
            const fallbackCents = baseDistributionCents[snapIdx - 1] ?? baseDistributionCents[baseDistributionCents.length - 1] ?? 0;
            const snapCents = Math.max(
              toCents(snap.paid_amount),
              toCents(snap.original_amount),
              fallbackCents
            );
            if (snapCents > 0) {
              paymentsMap[snapIdx] = fromCents(snapCents);
            }
          }
        }
      }
    }
    const currentPaidCount = Object.values(paymentsMap).filter((v) => toCents(v) > 0).length;
    const targetPaidCount = Math.min(baseInstCount, declaredPaidCount);
    if (targetPaidCount > currentPaidCount) {
      let remainingToMark = targetPaidCount - currentPaidCount;
      for (let i = 1; i <= baseInstCount && remainingToMark > 0; i++) {
        if (toCents(paymentsMap[i] || 0) <= 0) {
          const slotCents = baseDistributionCents[i - 1] ?? 0;
          if (slotCents > 0) {
            paymentsMap[i] = fromCents(slotCents);
            remainingToMark--;
          }
        }
      }
    }
  }
  const list = [];
  let totalPaidCents = 0;
  const paidIndices = [];
  const unpaidIndices = [];
  const paidCentsMap = {};
  for (let i = 1; i <= baseInstCount; i++) {
    const pCents = Math.max(0, toCents(paymentsMap[i] || 0));
    paidCentsMap[i] = pCents;
    if (pCents > 0) {
      totalPaidCents += pCents;
      paidIndices.push(i);
    } else {
      unpaidIndices.push(i);
    }
  }
  const extraKeys = Object.keys(paymentsMap).map(Number).filter((k) => !isNaN(k) && k > baseInstCount).sort((a, b) => a - b);
  for (const k of extraKeys) {
    const pCents = Math.max(0, toCents(paymentsMap[k] || 0));
    paidCentsMap[k] = pCents;
    if (pCents > 0) {
      totalPaidCents += pCents;
      paidIndices.push(k);
    } else {
      unpaidIndices.push(k);
    }
  }
  const remainingCents = Math.max(0, totalCents - totalPaidCents);
  const isSettledInFull = totalCents > 0 && remainingCents === 0 && paidIndices.length > 0;
  if (remainingCents > 0 && unpaidIndices.length === 0) {
    const maxIdx = Math.max(baseInstCount, ...Object.keys(paymentsMap).map(Number).filter((n) => !isNaN(n)), 0);
    const extraIdx = maxIdx + 1;
    unpaidIndices.push(extraIdx);
    paidCentsMap[extraIdx] = 0;
  }
  const allIndices = Array.from(/* @__PURE__ */ new Set([...paidIndices, ...unpaidIndices])).sort((a, b) => a - b);
  if (unpaidIndices.length > 0) {
    const expectedCentsMap = {};
    for (const idx of paidIndices) {
      expectedCentsMap[idx] = paidCentsMap[idx] || 0;
    }
    const unpaidDistribution = distributeCents(remainingCents, unpaidIndices.length);
    for (let i = 0; i < unpaidIndices.length; i++) {
      expectedCentsMap[unpaidIndices[i]] = unpaidDistribution[i];
    }
    for (const idx of allIndices) {
      const isPaid = paidIndices.includes(idx) || isSettledInFull;
      const paidVal = fromCents(paidCentsMap[idx] || 0);
      const expectedVal = fromCents(expectedCentsMap[idx] || 0);
      list.push({
        index: idx,
        expectedAmount: expectedVal,
        paidAmount: paidVal,
        dueDate: getInstallmentDate(sale, idx),
        status: isPaid ? "fully_paid" : "pending"
      });
    }
  } else {
    for (const idx of allIndices) {
      const paidVal = fromCents(paidCentsMap[idx] || 0);
      list.push({
        index: idx,
        expectedAmount: paidVal,
        paidAmount: paidVal,
        dueDate: getInstallmentDate(sale, idx),
        status: "fully_paid"
      });
    }
  }
  return list;
}
function buildClientLookupIndexes(clientsList = []) {
  const byId = /* @__PURE__ */ new Map();
  const byName = /* @__PURE__ */ new Map();
  const byCpf = /* @__PURE__ */ new Map();
  const byPhone = /* @__PURE__ */ new Map();
  for (const c of clientsList || []) {
    if (!c) continue;
    if (c.id && !byId.has(c.id)) byId.set(c.id, c);
    if (c.name) {
      const normName = String(c.name).trim().toLowerCase();
      if (normName && !byName.has(normName)) byName.set(normName, c);
    }
    if (c.cpf) {
      const normCpf = String(c.cpf).replace(/\D/g, "");
      if (normCpf && !byCpf.has(normCpf)) byCpf.set(normCpf, c);
    }
    if (c.phone) {
      const normPhone = String(c.phone).replace(/\D/g, "");
      if (normPhone && !byPhone.has(normPhone)) byPhone.set(normPhone, c);
    }
  }
  return { byId, byName, byCpf, byPhone };
}
function isSaleClientDeleted(sale, clientsList = [], precomputedIndexes) {
  if (!sale) return false;
  const deletedIds = getCachedLocalJson("db_deleted_clients", []);
  const deletedSet = deletedIds.length > 0 ? new Set(deletedIds) : null;
  const saleClientId = String(sale.client_id || sale.client?.id || "").trim();
  if (saleClientId && deletedSet?.has(saleClientId)) {
    return true;
  }
  const indexes = precomputedIndexes || buildClientLookupIndexes(clientsList);
  const hasActiveClients = Array.isArray(clientsList) && clientsList.length > 0;
  if (saleClientId && hasActiveClients) {
    if (indexes.byId.has(saleClientId)) return false;
    const saleCpf = String(sale.client_cpf || sale.client?.cpf || sale.cpf || "").replace(/\D/g, "");
    if (saleCpf && indexes.byCpf.has(saleCpf)) return false;
    const salePhone = String(sale.client_phone || sale.client?.phone || sale.phone || "").replace(/\D/g, "");
    if (salePhone && indexes.byPhone.has(salePhone)) return false;
    return true;
  }
  if (!saleClientId) {
    const deletedMeta = getCachedLocalJson(
      "db_deleted_clients_meta",
      []
    );
    if (deletedMeta.length > 0) {
      const saleCpf = String(sale.client_cpf || sale.client?.cpf || sale.cpf || "").replace(/\D/g, "");
      const salePhone = String(sale.client_phone || sale.client?.phone || sale.phone || "").replace(/\D/g, "");
      const saleName = String(sale.client_name || sale.client?.name || "").trim().toLowerCase();
      const matchedActive = saleCpf && indexes.byCpf.has(saleCpf) || salePhone && indexes.byPhone.has(salePhone) || saleName && indexes.byName.has(saleName);
      if (!matchedActive) {
        const matchedDeleted = deletedMeta.some((d) => {
          const dCpf = String(d?.cpf || "").replace(/\D/g, "");
          const dPhone = String(d?.phone || "").replace(/\D/g, "");
          const dName = String(d?.name || "").trim().toLowerCase();
          return saleCpf && dCpf && saleCpf === dCpf || salePhone && dPhone && salePhone === dPhone || saleName && dName && saleName === dName;
        });
        if (matchedDeleted) return true;
      }
    }
  }
  return false;
}
function getSaleNotifications(salesList, clientsList = [], iphonesList = [], consolesList = [], snapshotsList) {
  const notifications = [];
  if (!salesList || salesList.length === 0) return notifications;
  const today = (0, import_date_fns.startOfDay)(/* @__PURE__ */ new Date());
  const clientIndexes = buildClientLookupIndexes(clientsList);
  const { byId: clientsById, byName: clientsByName, byCpf: clientsByCpf, byPhone: clientsByPhone } = clientIndexes;
  const iphonesById = /* @__PURE__ */ new Map();
  for (const ip of iphonesList || []) {
    if (ip?.id) iphonesById.set(ip.id, ip);
  }
  const consolesById = /* @__PURE__ */ new Map();
  for (const con of consolesList || []) {
    if (con?.id) consolesById.set(con.id, con);
  }
  const resolveIndexedSaleClient = (sale) => {
    if (!sale) return null;
    if (sale.client_id) {
      const found = clientsById.get(sale.client_id);
      if (found) return found;
    }
    if (sale.client && typeof sale.client === "object" && (sale.client.name || sale.client.phone)) {
      return {
        id: sale.client_id || sale.client.id || "embedded",
        name: sale.client.name || sale.client_name || "Cliente",
        phone: sale.client.phone || sale.client_phone || sale.phone || "",
        cpf: sale.client.cpf || sale.client_cpf || sale.cpf || "",
        email: sale.client.email || sale.client_email || "",
        address: sale.client.address || sale.client_address || "",
        city: sale.client.city || sale.client_city || "",
        state: sale.client.state || sale.client_state || ""
      };
    }
    const saleName = sale.client_name || sale.client?.name;
    if (saleName) {
      const found = clientsByName.get(String(saleName).trim().toLowerCase());
      if (found) return found;
    }
    const saleCpf = sale.client_cpf || sale.client?.cpf;
    if (saleCpf) {
      const found = clientsByCpf.get(String(saleCpf).replace(/\D/g, ""));
      if (found) return found;
    }
    const salePhone = sale.client_phone || sale.client?.phone || sale.phone;
    if (salePhone) {
      const found = clientsByPhone.get(String(salePhone).replace(/\D/g, ""));
      if (found) return found;
    }
    if (sale.client_name || sale.client_phone || sale.client_cpf) {
      return {
        id: sale.client_id || "flat",
        name: sale.client_name || "Cliente Sem Nome",
        phone: sale.client_phone || sale.phone || "",
        cpf: sale.client_cpf || sale.cpf || "",
        email: sale.client_email || sale.email || "",
        address: sale.client_address || sale.address || "",
        city: sale.client_city || sale.city || "",
        state: sale.client_state || sale.state || ""
      };
    }
    return null;
  };
  for (const sale of salesList) {
    if (!sale || !sale.installments || Number(sale.installments) <= 1) continue;
    if (isSaleClientDeleted(sale, clientsList, clientIndexes)) continue;
    const calculatedList = getCalculatedInstallments(sale, void 0, snapshotsList);
    const totalPendingCents = calculatedList.filter((inst) => inst.status === "pending").reduce((acc, inst) => acc + Math.max(0, toCents(inst.expectedAmount)), 0);
    if (totalPendingCents <= 0) continue;
    const client = resolveIndexedSaleClient(sale);
    const iphone = sale.iphone_id ? iphonesById.get(sale.iphone_id) : void 0;
    const consoleObj = sale.console_id ? consolesById.get(sale.console_id) : void 0;
    const categoryName = consoleObj ? consoleObj.category === "tv" ? "TV" : consoleObj.category === "rice_cooker" ? "Panela El\xE9trica" : consoleObj.category === "outro" ? "Eletro" : "Console" : "Aparelho";
    const itemName = iphone ? `${iphone.model} ${iphone.storage}` : consoleObj ? `${categoryName} ${consoleObj.model}` : "Aparelho";
    for (const inst of calculatedList) {
      if (inst.status === "pending" && toCents(inst.expectedAmount) > 0) {
        const dueDay = (0, import_date_fns.startOfDay)(inst.dueDate);
        const daysDiff = (0, import_date_fns.differenceInDays)(dueDay, today);
        notifications.push({
          id: `${sale.id}_inst_${inst.index}`,
          clientName: client?.name || "Cliente Sem Nome",
          clientPhone: client?.phone ? client.phone.replace(/\D/g, "") : "",
          itemName,
          installmentIndex: inst.index,
          expectedAmount: inst.expectedAmount,
          dueDate: inst.dueDate,
          status: inst.status,
          daysDiff,
          saleId: sale.id,
          saleData: sale,
          clientData: client,
          iphoneData: iphone,
          consoleData: consoleObj
        });
      }
    }
  }
  return notifications.sort((a, b) => a.daysDiff - b.daysDiff);
}

// server.ts
process.on("uncaughtException", (err) => {
  console.error("[Server Daemon] Uncaught exception safely handled:", err);
});
process.on("unhandledRejection", (reason) => {
  console.error("[Server Daemon] Unhandled rejection safely handled:", reason);
});
var app = (0, import_express.default)();
var PORT = 3e3;
async function supabaseQuery(table, userId) {
  try {
    const cloudDb = readCloudDb();
    const rows = cloudDb[table] || [];
    if (userId) {
      return rows.filter((r) => !r.user_id || r.user_id === userId);
    }
    return rows;
  } catch {
    return [];
  }
}
app.use(import_express.default.json({ limit: "15mb" }));
var sanitizeSafeImageDataUrl = (val) => {
  if (typeof val !== "string") return "";
  const trimmed = val.trim();
  if (!trimmed) return "";
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    if (trimmed.length > 5 * 1024 * 1024) return "";
    return trimmed;
  }
  if (/^https?:\/\/[^\s"'<>]+$/i.test(trimmed) && trimmed.length <= 2048) {
    return trimmed;
  }
  return "";
};
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Godshop-Bridge");
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});
var PUBLIC_DIR = import_path.default.join(process.cwd(), "public");
if (import_fs.default.existsSync(PUBLIC_DIR)) {
  app.use(import_express.default.static(PUBLIC_DIR));
}
app.get("/manifest.json", (req, res) => {
  const manifestPath = import_path.default.join(process.cwd(), "public", "manifest.json");
  if (import_fs.default.existsSync(manifestPath)) {
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    return res.sendFile(manifestPath);
  }
  const distManifestPath = import_path.default.join(process.cwd(), "dist", "manifest.json");
  if (import_fs.default.existsSync(distManifestPath)) {
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    return res.sendFile(distManifestPath);
  }
  res.status(404).json({ error: "Manifest not found" });
});
var DATA_DIR = process.env.VERCEL ? import_path.default.join("/tmp", "data") : import_path.default.join(process.cwd(), "data");
var SALES_FILE = import_path.default.join(DATA_DIR, "public_sales.json");
var CLIENTS_FILE = import_path.default.join(DATA_DIR, "public_clients.json");
var SETTINGS_FILE = import_path.default.join(DATA_DIR, "public_settings.json");
var TOKENS_FILE = import_path.default.join(DATA_DIR, "public_tokens.json");
var USERS_FILE = import_path.default.join(DATA_DIR, "public_users.json");
var CLOUD_DB_FILE = import_path.default.join(DATA_DIR, "cloud_database.json");
var PAIRING_FILE = import_path.default.join(DATA_DIR, "device_pairing.json");
var atomicWriteFileSync = (filePath, data) => {
  const tempPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).substring(2)}`;
  import_fs.default.writeFileSync(tempPath, JSON.stringify(data, null, 2), "utf8");
  import_fs.default.renameSync(tempPath, filePath);
};
try {
  if (!import_fs.default.existsSync(DATA_DIR)) {
    import_fs.default.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!import_fs.default.existsSync(SALES_FILE)) {
    atomicWriteFileSync(SALES_FILE, {});
  }
  if (!import_fs.default.existsSync(CLIENTS_FILE)) {
    atomicWriteFileSync(CLIENTS_FILE, {});
  }
  if (!import_fs.default.existsSync(SETTINGS_FILE)) {
    atomicWriteFileSync(SETTINGS_FILE, {});
  }
  if (!import_fs.default.existsSync(TOKENS_FILE)) {
    atomicWriteFileSync(TOKENS_FILE, {});
  }
  if (!import_fs.default.existsSync(PAIRING_FILE)) {
    atomicWriteFileSync(PAIRING_FILE, {});
  }
  if (!import_fs.default.existsSync(CLOUD_DB_FILE)) {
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
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    };
    atomicWriteFileSync(CLOUD_DB_FILE, initialCloudDb);
  }
  if (!import_fs.default.existsSync(USERS_FILE)) {
    const defaultUsers = [
      {
        id: "usr-1",
        name: "Kaleb Santos",
        email: "kalebsantos06@gmail.com",
        phone: "(11) 99999-9999",
        role: "Administrador",
        status: "Ativo",
        created_at: (/* @__PURE__ */ new Date()).toISOString()
      }
    ];
    atomicWriteFileSync(USERS_FILE, defaultUsers);
  }
} catch (fsErr) {
  console.warn("[Vercel FS Warning] Initializing local files in fallback mode:", fsErr);
}
var sanitizeJsonString = (str) => {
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
        if (code < 32 && char !== "\n" && char !== "\r" && char !== "	") {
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
          else if (char === "	") result += "\\t";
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
var safeJsonParse = (raw, defaultValue) => {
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
        console.error("Safe JSON parse error:", e1?.message);
        return defaultValue;
      }
    }
  }
};
var readCloudDb = () => {
  try {
    if (!import_fs.default.existsSync(CLOUD_DB_FILE)) {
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
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      };
    }
    const content = import_fs.default.readFileSync(CLOUD_DB_FILE, "utf8");
    const parsed = safeJsonParse(content, {});
    const normalizeKnownServerSale = (s) => {
      if (!s) return s;
      const clientName = (s.client_name || "").toLowerCase();
      if (s.id === "7ab8846f-1d26-4591-908c-b8fa6742edfb" || clientName.includes("paula")) {
        return {
          ...s,
          iphone_id: s.iphone_id || "089025de-e939-432c-8204-29f95ed02821",
          buy_price: s.buy_price || 700
        };
      }
      if (s.id === "d9d66639-2db6-4991-9074-39d019d80097" || clientName.includes("yuri") && Number(s.sell_price) === 1950) {
        return {
          ...s,
          iphone_id: s.iphone_id || "6a34a484-559e-47ea-b9b7-bf3d5819f81b",
          buy_price: s.buy_price || 1400
        };
      }
      if (s.id === "8c306f94-7380-4c59-bccc-b9b9076392c4") {
        let parsedItems = s.items;
        if (typeof parsedItems === "string") {
          parsedItems = safeJsonParse(parsedItems, []);
        }
        const itemsArr = Array.isArray(parsedItems) && parsedItems.length > 0 ? parsedItems.map((it, idx) => idx === 0 ? {
          ...it,
          name: it?.name || "PlayStation 5 Slim 1T Digital (PS5)",
          price: 4e3,
          cost_price: Number(it?.cost_price) > 0 ? Number(it.cost_price) : 3150,
          buy_price: Number(it?.buy_price) > 0 ? Number(it.buy_price) : 3150,
          quantity: it?.quantity || 1
        } : it) : [{
          id: s.console_id || "c7d34c9b-2b5b-4eaa-9d0a-e17588d2e7fc",
          name: s.item_name || "PlayStation 5 Slim 1T Digital (PS5)",
          type: "console",
          price: 4e3,
          quantity: 1,
          cost_price: 3150,
          buy_price: 3150
        }];
        let custObj = typeof s.custom_payments === "string" ? safeJsonParse(s.custom_payments, {}) : s.custom_payments || {};
        const paidSum = Object.values(custObj).reduce((acc, v) => acc + (Number(v) || 0), 0);
        const settledCustomPayments = JSON.stringify({
          "1": 500,
          "2": 500,
          "3": 600,
          "4": 700,
          "5": 600,
          "6": 500,
          "7": 600
        });
        const needsFix = paidSum < 4e3 || Number(s.installments_paid || 0) < 7;
        return {
          ...s,
          buy_price: Number(s.buy_price) > 0 ? Number(s.buy_price) : 3150,
          cost_price: Number(s.cost_price) > 0 ? Number(s.cost_price) : 3150,
          sell_price: 4e3,
          down_payment: 0,
          items: itemsArr,
          installments: needsFix ? 7 : Number(s.installments) || 7,
          installments_paid: needsFix ? 7 : Number(s.installments_paid || 7),
          custom_payments: needsFix ? settledCustomPayments : typeof s.custom_payments === "string" ? s.custom_payments : JSON.stringify(custObj)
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
      updated_at: parsed.updated_at || (/* @__PURE__ */ new Date()).toISOString()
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
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
};
var writeCloudDb = (data) => {
  try {
    data.updated_at = (/* @__PURE__ */ new Date()).toISOString();
    atomicWriteFileSync(CLOUD_DB_FILE, data);
  } catch (err) {
    console.error("Error writing cloud db file:", err);
  }
};
var readPublicUsers = () => {
  try {
    if (!import_fs.default.existsSync(USERS_FILE)) return [];
    const content = import_fs.default.readFileSync(USERS_FILE, "utf8");
    return safeJsonParse(content, []);
  } catch (err) {
    console.error("Error reading public users file:", err);
    return [];
  }
};
var writePublicUsers = (data) => {
  try {
    atomicWriteFileSync(USERS_FILE, data);
  } catch (err) {
    console.error("Error writing public users file:", err);
  }
};
var ALL_CLOUD_TABLES = [
  "suppliers",
  "clients",
  "iphones",
  "consoles",
  "prices",
  "sales",
  "purchases",
  "products",
  "product_units",
  "fiscal_documents",
  "fiscal_configs",
  "gifts",
  "gift_purchases",
  "gift_dispatches",
  "accessory_sales",
  "product_photos",
  "users",
  "notes",
  "note_checklist_items",
  "note_audio",
  "warranty_history",
  "collection_history",
  "collection_snapshots"
];
var filterDeletedItems = (db) => {
  if (!db) return db;
  const deletedIdsMap = db.deleted_ids || {};
  for (const table of ALL_CLOUD_TABLES) {
    if (Array.isArray(db[table]) && Array.isArray(deletedIdsMap[table]) && deletedIdsMap[table].length > 0) {
      const deletedSet = new Set(deletedIdsMap[table]);
      db[table] = db[table].filter((i) => i && i.id && !deletedSet.has(i.id));
    }
  }
  return db;
};
var CLOUD_MIRROR_URL = (process.env.GODSHOP_CLOUD_URL || "https://godshop.pages.dev").replace(/\/+$/, "");
var parseServerTimestampMs = (val) => {
  if (!val) return 0;
  const t = new Date(String(val)).getTime();
  return Number.isFinite(t) ? t : 0;
};
var parseServerCustomPaymentsObj = (raw) => {
  if (!raw) return {};
  const obj = typeof raw === "string" ? safeJsonParse(raw, {}) : raw;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const n = Number(v);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
};
var mergeServerCustomPaymentObjects = (exCust, inCust, exTime, inTime) => {
  const keys = /* @__PURE__ */ new Set([...Object.keys(exCust), ...Object.keys(inCust)]);
  const merged = {};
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
var mergeServerSalesRecord = (existingItem, item, now) => {
  const existingTime = parseServerTimestampMs(existingItem.updated_at || existingItem.created_at);
  const incomingTime = parseServerTimestampMs(item.updated_at || item.created_at);
  const isIncomingNewer = incomingTime > existingTime + 500;
  const isExistingNewer = existingTime > incomingTime + 500;
  const merged = incomingTime >= existingTime ? { ...existingItem, ...item } : { ...item, ...existingItem };
  const exPaid = Number(existingItem.installments_paid) || 0;
  const inPaid = Number(item.installments_paid) || 0;
  if (isIncomingNewer && item.installments_paid !== void 0) {
    merged.installments_paid = inPaid;
  } else if (isExistingNewer && existingItem.installments_paid !== void 0) {
    merged.installments_paid = exPaid;
  } else {
    merged.installments_paid = Math.max(exPaid, inPaid);
  }
  try {
    const exCust = parseServerCustomPaymentsObj(existingItem.custom_payments);
    const inCust = parseServerCustomPaymentsObj(item.custom_payments);
    const mergedCust = mergeServerCustomPaymentObjects(exCust, inCust, existingTime, incomingTime);
    if (Object.keys(mergedCust).length > 0 || item.custom_payments !== void 0 || existingItem.custom_payments !== void 0) {
      merged.custom_payments = JSON.stringify(mergedCust);
    }
  } catch {
  }
  const hasExSig = Boolean(existingItem.signature_data && existingItem.signature_data !== "[truncated]");
  const hasInSig = Boolean(item.signature_data && item.signature_data !== "[truncated]");
  if (hasExSig && !hasInSig) {
    merged.signature_data = existingItem.signature_data;
    merged.signed_at = existingItem.signed_at || item.signed_at;
    merged.signed_ip = existingItem.signed_ip || item.signed_ip;
  } else if (hasInSig) {
    merged.signature_data = item.signature_data;
    merged.signed_at = item.signed_at || existingItem.signed_at;
    merged.signed_ip = item.signed_ip || existingItem.signed_ip;
  } else if (!merged.signature_data || merged.signature_data === "[truncated]") {
    const snapSig = merged.formalization_snapshot?.signatureData || existingItem.formalization_snapshot?.signatureData || item.formalization_snapshot?.signatureData;
    if (typeof snapSig === "string" && snapSig.length > 10 && snapSig !== "[truncated]") {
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
  const exFreq = String(existingItem.installment_frequency || "").trim();
  const inFreq = String(item.installment_frequency || "").trim();
  if ((exFreq === "Semanal" || exFreq === "Quinzenal") && (!inFreq || inFreq === "Mensal" && !isIncomingNewer)) {
    merged.installment_frequency = exFreq;
  } else if (inFreq === "Semanal" || inFreq === "Quinzenal") {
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
  const clientName = (merged.client_name || "").toLowerCase();
  if (merged.id === "7ab8846f-1d26-4591-908c-b8fa6742edfb" || clientName.includes("paula")) {
    merged.iphone_id = merged.iphone_id || "089025de-e939-432c-8204-29f95ed02821";
    merged.buy_price = merged.buy_price || 700;
  } else if (merged.id === "d9d66639-2db6-4991-9074-39d019d80097" || clientName.includes("yuri") && Number(merged.sell_price) === 1950) {
    merged.iphone_id = merged.iphone_id || "6a34a484-559e-47ea-b9b7-bf3d5819f81b";
    merged.buy_price = merged.buy_price || 1400;
  } else if (merged.id === "8c306f94-7380-4c59-bccc-b9b9076392c4") {
    merged.buy_price = Number(merged.buy_price) > 0 ? Number(merged.buy_price) : 3150;
    merged.cost_price = Number(merged.cost_price) > 0 ? Number(merged.cost_price) : 3150;
    merged.sell_price = 4e3;
    merged.down_payment = 0;
    merged.installments = 7;
    merged.installments_paid = 7;
    merged.custom_payments = JSON.stringify({
      "1": 500,
      "2": 500,
      "3": 600,
      "4": 700,
      "5": 600,
      "6": 500,
      "7": 600
    });
    if (Array.isArray(merged.items) && merged.items.length > 0) {
      merged.items = merged.items.map((it, idx) => idx === 0 ? {
        ...it,
        price: 4e3,
        cost_price: Number(it?.cost_price) > 0 ? Number(it.cost_price) : 3150,
        buy_price: Number(it?.buy_price) > 0 ? Number(it.buy_price) : 3150
      } : it);
    }
  }
  merged.updated_at = (incomingTime >= existingTime ? item.updated_at : existingItem.updated_at) || now;
  return merged;
};
var mergeCloudDataIntoDb = (current, incoming) => {
  if (!incoming || typeof incoming !== "object") return current;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!current.deleted_ids) current.deleted_ids = {};
  if (incoming.deleted_ids && typeof incoming.deleted_ids === "object") {
    for (const table of ALL_CLOUD_TABLES) {
      if (Array.isArray(incoming.deleted_ids[table])) {
        const existingDeleted = new Set(current.deleted_ids[table] || []);
        for (const id of incoming.deleted_ids[table]) {
          if (id) existingDeleted.add(id);
        }
        current.deleted_ids[table] = Array.from(existingDeleted);
      }
    }
  }
  const existingSalesTimeMap = /* @__PURE__ */ new Map();
  const incomingSalesTimeMap = /* @__PURE__ */ new Map();
  for (const s of current.sales || []) {
    if (s?.id) existingSalesTimeMap.set(s.id, parseServerTimestampMs(s.updated_at || s.created_at));
  }
  if (Array.isArray(incoming.sales)) {
    for (const s of incoming.sales) {
      if (s?.id) incomingSalesTimeMap.set(s.id, parseServerTimestampMs(s.updated_at || s.created_at));
    }
  }
  const mergedSalesMap = /* @__PURE__ */ new Map();
  for (const table of ALL_CLOUD_TABLES) {
    const deletedSet = new Set(current.deleted_ids[table] || []);
    if (Array.isArray(incoming[table])) {
      const existingList = Array.isArray(current[table]) ? current[table] : [];
      const itemMap = /* @__PURE__ */ new Map();
      for (const item of existingList) {
        if (item && item.id && !deletedSet.has(item.id)) {
          itemMap.set(item.id, item);
        }
      }
      for (const item of incoming[table]) {
        if (item && item.id && !deletedSet.has(item.id)) {
          const existingItem = itemMap.get(item.id);
          let merged;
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
      current[table] = current[table].filter((i) => i && i.id && !deletedSet.has(i.id));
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
              "1": 500,
              "2": 500,
              "3": 600,
              "4": 700,
              "5": 600,
              "6": 500,
              "7": 600
            });
          } else {
            current.custom_payments[saleId] = JSON.stringify(mergedObj);
          }
        } catch {
          current.custom_payments[saleId] = val;
        }
      }
    }
  }
  for (const [saleId, mergedSale] of mergedSalesMap.entries()) {
    if (mergedSale.custom_payments !== void 0) {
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
      current.sales = current.sales.map((s) => {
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
      current.sales = current.sales.map((s) => {
        if (s && s.id && current.custom_installments[s.id] && Number(s.installments || 1) <= 1) {
          return { ...s, installments: current.custom_installments[s.id] };
        }
        return s;
      });
    }
  }
  if (incoming.store_settings && typeof incoming.store_settings === "object") {
    current.store_settings = {
      ...current.store_settings || {},
      ...incoming.store_settings
    };
  }
  return current;
};
var lastUpstreamStatsSig = "";
var lastUpstreamCheckTs = 0;
var upstreamSyncInFlight = null;
var isMirrorBridgeEnabled = (req) => {
  if (process.env.GODSHOP_DISABLE_CLOUD_MIRROR === "1") return false;
  if (!CLOUD_MIRROR_URL) return false;
  if (req?.headers["x-godshop-bridge"] === "1") return false;
  try {
    const upstreamHost = new URL(CLOUD_MIRROR_URL).host.toLowerCase();
    const reqHost = String(req?.headers["x-forwarded-host"] || req?.headers.host || "").toLowerCase();
    if (reqHost && reqHost === upstreamHost) return false;
  } catch {
  }
  return true;
};
var syncFromUpstreamIfNeeded = async (force = false) => {
  if (!isMirrorBridgeEnabled()) return;
  const nowTs = Date.now();
  if (!force && nowTs - lastUpstreamCheckTs < 2e3) return;
  if (upstreamSyncInFlight) return upstreamSyncInFlight;
  upstreamSyncInFlight = (async () => {
    lastUpstreamCheckTs = Date.now();
    try {
      const statsCtrl = new AbortController();
      const statsTimer = setTimeout(() => statsCtrl.abort(), 2200);
      const statsRes = await fetch(`${CLOUD_MIRROR_URL}/api/cloud-db/stats`, {
        headers: { Accept: "application/json", "X-Godshop-Bridge": "1" },
        signal: statsCtrl.signal
      }).finally(() => clearTimeout(statsTimer));
      if (!statsRes.ok) return;
      const statsJson = await statsRes.json();
      const st = statsJson?.stats;
      if (!st) return;
      const sig = `${st.updated_at || ""}|${st.sales || 0}|${st.clients || 0}|${st.iphones || 0}|${st.consoles || 0}|${st.custom_payments || 0}|${st.collection_snapshots || 0}|${st.collection_history || 0}`;
      if (!force && sig === lastUpstreamStatsSig) return;
      const pullCtrl = new AbortController();
      const pullTimer = setTimeout(() => pullCtrl.abort(), 6e3);
      const pullRes = await fetch(`${CLOUD_MIRROR_URL}/api/cloud-db`, {
        headers: { Accept: "application/json", "X-Godshop-Bridge": "1" },
        signal: pullCtrl.signal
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
    } finally {
      upstreamSyncInFlight = null;
    }
  })();
  return upstreamSyncInFlight;
};
var mirrorMutationToUpstream = async (endpointPath, method, payload) => {
  if (!isMirrorBridgeEnabled()) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3e3);
    const res = await fetch(`${CLOUD_MIRROR_URL}${endpointPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Godshop-Bridge": "1"
      },
      body: payload !== void 0 ? JSON.stringify(payload) : void 0,
      signal: ctrl.signal
    }).finally(() => clearTimeout(timer));
    if (res.ok) {
      lastUpstreamStatsSig = "";
    }
  } catch {
  }
};
app.get("/api/cloud-db", async (req, res) => {
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      syncFromUpstreamIfNeeded(),
      new Promise((resolve) => setTimeout(resolve, 2500))
    ]);
  }
  const db = filterDeletedItems(readCloudDb());
  res.json({ success: true, data: db });
});
app.get("/api/cloud-db/stats", async (req, res) => {
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      syncFromUpstreamIfNeeded(),
      new Promise((resolve) => setTimeout(resolve, 2e3))
    ]);
  }
  const db = filterDeletedItems(readCloudDb());
  const pubSalesMap = readPublicSales();
  let publicSalesSigned = 0;
  let publicSalesUpdatedAt = "";
  for (const entry of Object.values(pubSalesMap || {})) {
    if (!entry) continue;
    const hasSig = Boolean(entry.signature_data || entry.signed_at || entry.signatureInfo?.signature_data || entry.signatureInfo?.signed_at);
    if (hasSig) {
      publicSalesSigned++;
      const ts = String(entry.signed_at || entry.updated_at || "");
      if (ts > publicSalesUpdatedAt) publicSalesUpdatedAt = ts;
    }
  }
  const signedSales = (db.sales || []).filter((s) => Boolean(s?.signature_data || s?.signed_at)).length;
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
app.post("/api/cloud-db/push", async (req, res) => {
  const incoming = req.body.data || {};
  const current = readCloudDb();
  mergeCloudDataIntoDb(current, incoming);
  writeCloudDb(current);
  console.log(`[Cloud DB Sync] Synced from device: ${current.iphones.length} iphones, ${current.clients.length} clients, ${current.sales.length} sales, ${current.prices.length} prices.`);
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      mirrorMutationToUpstream("/api/cloud-db/push", "POST", { data: incoming }),
      new Promise((resolve) => setTimeout(resolve, 2200))
    ]);
  }
  res.json({
    success: true,
    message: "Banco de dados sincronizado na nuvem com sucesso!",
    data: filterDeletedItems(current)
  });
});
app.get("/api/cloud-db/:table", async (req, res) => {
  const { table } = req.params;
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      syncFromUpstreamIfNeeded(),
      new Promise((resolve) => setTimeout(resolve, 2e3))
    ]);
  }
  const db = filterDeletedItems(readCloudDb());
  const list = db[table] || [];
  res.json({ success: true, data: list });
});
function mergeServerPublicSalesRecord(existingItem, item, now) {
  const exTime = parseServerTimestampMs(existingItem.updated_at || existingItem.created_at);
  const inTime = parseServerTimestampMs(item.updated_at || item.created_at);
  const merged = inTime >= exTime ? { ...existingItem, ...item } : { ...item, ...existingItem };
  const resetRequested = Boolean(item.resetActiveSignatureForNewVersion || item.sale_data?.resetActiveSignatureForNewVersion);
  if (!resetRequested) {
    const exSig = existingItem.signature_data && existingItem.signature_data !== "[truncated]" ? existingItem.signature_data : existingItem.sale_data?.signatureInfo?.signature_data || existingItem.sale_data?.signature_data;
    const inSig = item.signature_data && item.signature_data !== "[truncated]" ? item.signature_data : item.sale_data?.signatureInfo?.signature_data || item.sale_data?.signature_data;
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
        ...exSaleData.signatureInfo && !inSaleData.signatureInfo ? { signatureInfo: exSaleData.signatureInfo } : {},
        ...exSaleData.signature_data && !inSaleData.signature_data ? { signature_data: exSaleData.signature_data } : {},
        ...exSaleData.formalizationSnapshot && !inSaleData.formalizationSnapshot ? { formalizationSnapshot: exSaleData.formalizationSnapshot } : {},
        ...Array.isArray(exSaleData.formalizationHistory) && (!Array.isArray(inSaleData.formalizationHistory) || inSaleData.formalizationHistory.length === 0) ? { formalizationHistory: exSaleData.formalizationHistory } : {}
      };
    }
  }
  merged.updated_at = (inTime >= exTime ? item.updated_at : existingItem.updated_at) || now;
  return merged;
}
app.post("/api/cloud-db/:table", async (req, res) => {
  const { table } = req.params;
  const item = req.body;
  if (!item || !item.id) {
    return res.status(400).json({ error: "Item com ID \xE9 obrigat\xF3rio" });
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const db = readCloudDb();
  if (!Array.isArray(db[table])) {
    db[table] = [];
  }
  if (!db.deleted_ids) db.deleted_ids = {};
  if (Array.isArray(db.deleted_ids[table])) {
    db.deleted_ids[table] = db.deleted_ids[table].filter((id) => id !== item.id);
  }
  const stampedItem = { ...item, updated_at: item.updated_at || now };
  const existingIdx = db[table].findIndex((i) => i.id === item.id);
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
  if (table === "sales") {
    if (!db.custom_payments) db.custom_payments = {};
    if (savedRecord.custom_payments !== void 0) {
      db.custom_payments[item.id] = JSON.stringify(parseServerCustomPaymentsObj(savedRecord.custom_payments));
    }
    if (!db.custom_frequencies) db.custom_frequencies = {};
    if (savedRecord.installment_frequency === "Semanal" || savedRecord.installment_frequency === "Quinzenal") {
      db.custom_frequencies[item.id] = savedRecord.installment_frequency;
    } else if (savedRecord.installment_frequency === "Mensal") {
      delete db.custom_frequencies[item.id];
    }
    if (!db.custom_installments) db.custom_installments = {};
    const instNum = Math.round(Number(savedRecord.installments || 1));
    if (instNum > 1) {
      db.custom_installments[item.id] = instNum;
    } else if (savedRecord.installments !== void 0) {
      delete db.custom_installments[item.id];
    }
  }
  writeCloudDb(db);
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      mirrorMutationToUpstream(`/api/cloud-db/${encodeURIComponent(table)}`, "POST", savedRecord),
      new Promise((resolve) => setTimeout(resolve, 2200))
    ]);
  }
  res.json({ success: true, data: savedRecord });
});
app.put("/api/cloud-db/:table/:id", async (req, res) => {
  const { table, id } = req.params;
  const updates = req.body || {};
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const db = readCloudDb();
  if (!Array.isArray(db[table])) {
    db[table] = [];
  }
  if (!db.deleted_ids) db.deleted_ids = {};
  if (Array.isArray(db.deleted_ids[table])) {
    db.deleted_ids[table] = db.deleted_ids[table].filter((delId) => delId !== id);
  }
  const stampedUpdates = { ...updates, id, updated_at: updates.updated_at || now };
  const existingIdx = db[table].findIndex((i) => i.id === id);
  let savedRecord = stampedUpdates;
  if (existingIdx >= 0) {
    const existingItem = db[table][existingIdx];
    savedRecord = table === "sales" ? mergeServerSalesRecord(existingItem, stampedUpdates, now) : table === "public_sales" ? mergeServerPublicSalesRecord(existingItem, stampedUpdates, now) : { ...existingItem, ...stampedUpdates, updated_at: stampedUpdates.updated_at };
    db[table][existingIdx] = savedRecord;
  } else {
    db[table].push(savedRecord);
  }
  if (table === "sales") {
    if (!db.custom_payments) db.custom_payments = {};
    if (savedRecord.custom_payments !== void 0) {
      db.custom_payments[id] = JSON.stringify(parseServerCustomPaymentsObj(savedRecord.custom_payments));
    }
    if (!db.custom_frequencies) db.custom_frequencies = {};
    if (savedRecord.installment_frequency === "Semanal" || savedRecord.installment_frequency === "Quinzenal") {
      db.custom_frequencies[id] = savedRecord.installment_frequency;
    } else if (savedRecord.installment_frequency === "Mensal") {
      delete db.custom_frequencies[id];
    }
    if (!db.custom_installments) db.custom_installments = {};
    if (savedRecord.installments !== void 0) {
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
      new Promise((resolve) => setTimeout(resolve, 2200))
    ]);
  }
  res.json({ success: true, data: savedRecord });
});
app.delete("/api/cloud-db/:table/:id", async (req, res) => {
  const { table, id } = req.params;
  const db = readCloudDb();
  if (!db.deleted_ids) db.deleted_ids = {};
  if (!Array.isArray(db.deleted_ids[table])) db.deleted_ids[table] = [];
  if (!db.deleted_ids[table].includes(id)) {
    db.deleted_ids[table].push(id);
  }
  if (Array.isArray(db[table])) {
    db[table] = db[table].filter((i) => i.id !== id);
  }
  writeCloudDb(db);
  if (isMirrorBridgeEnabled(req)) {
    await Promise.race([
      mirrorMutationToUpstream(`/api/cloud-db/${encodeURIComponent(table)}/${encodeURIComponent(id)}`, "DELETE"),
      new Promise((resolve) => setTimeout(resolve, 2200))
    ]);
  }
  res.json({ success: true, message: "Item removido da nuvem com sucesso" });
});
app.get("/api/app-url", (req, res) => {
  let proto = req.headers["x-forwarded-proto"] || "https";
  let host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000";
  console.log(`[URL Helper] Incoming Host: ${host}, Proto: ${proto}`);
  if (host.includes("://")) {
    const url = new URL(host);
    host = url.host;
    proto = url.protocol.replace(":", "");
  }
  if (host.includes(".run.app")) {
    proto = "https";
  }
  const origin = `${proto}://${host}`;
  console.log(`[URL Helper] Final Generated origin: ${origin}`);
  res.json({ origin });
});
app.get("/api/dailytip", async (req, res) => {
  const curatedFallbackTips = [
    "Inova\xE7\xE3o \xE9 dizer n\xE3o a mil coisas. Foque nos modelos de iPhone mais procurados para otimizar seu fluxo de caixa! \u2014 Inspirado em Steve Jobs",
    "O p\xF3s-venda excelente \xE9 sua melhor ferramenta de marketing. Um cliente satisfeito com a garantia trar\xE1 tr\xEAs novos compradores!",
    "Tenha sempre acess\xF3rios de alta margem (capas, pel\xEDculas, carregadores) vis\xEDveis no balc\xE3o de checkout para compras por impulso.",
    "Monitore a sa\xFAde da bateria dos iPhones seminovos em estoque. Aparelhos com sa\xFAde acima de 85% vendem muito mais r\xE1pido!",
    "Seu estoque parado \xE9 dinheiro congelado. Fa\xE7a combos de consoles antigos com jogos f\xEDsicos para girar o caixa com agilidade.",
    "Crie v\xEDdeos curtos comparando as c\xE2meras dos modelos de iPhone em estoque. O alcance org\xE2nico atrai clientes locais qualificados!",
    "Foque na velocidade e cordialidade do atendimento no Instagram e WhatsApp. Quem responde primeiro geralmente fecha a venda!",
    "Trabalhe com o sistema de 'Trade-In' (aceitar celular usado como parte do pagamento). Isso facilita o upgrade de aparelho do cliente.",
    "Seja transparente sobre as condi\xE7\xF5es f\xEDsicas e proced\xEAncia de cada item seminovo. A confian\xE7a vale mais do que uma venda \xFAnica.",
    "Ofere\xE7a kits prontos: console + jogo popular + controle extra. Pacotes facilitam a decis\xE3o de compra de pais e presentes.",
    "Pe\xE7a para cada cliente satisfeito deixar uma breve avalia\xE7\xE3o de 5 estrelas no Google. Isso aumenta drasticamente sua atra\xE7\xE3o local.",
    "A experi\xEAncia de unboxing e entrega \xE9 sagrada. Use sacolas personalizadas e fragr\xE2ncias sutis para marcar a mem\xF3ria do cliente.",
    "Acompanhe de perto seu lucro l\xEDquido real, e n\xE3o apenas o faturamento bruto. Conhe\xE7a suas margens em cada aparelho vendido.",
    "N\xE3o venda apenas hardware; venda divers\xE3o e conex\xE3o familiar. Clientes compram emo\xE7\xF5es e momentos de lazer incompar\xE1veis.",
    "Esteja sempre atento \xE0s datas de grandes lan\xE7amentos de jogos e novos iPhones para planejar suas campanhas de pr\xE9-venda com anteced\xEAncia!"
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
    const ai = new import_genai.GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
    const modelsToTry = ["gemini-3.7-flash", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-3.1-pro-preview"];
    let lastMessage = "";
    for (const modelName of modelsToTry) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: "D\xEA uma dica curta, pr\xE1tica e motivadora para um dono de loja de iPhones, celulares e games. Varie muito os temas: vendas, estoque, marketing, atendimento ou mentalidade. Ocasionalmente, cite ou se inspire em grandes empreendedores de sucesso (ex: Steve Jobs, Jeff Bezos, Fl\xE1vio Augusto, etc). Responda em portugu\xEAs, seja direto e impactante. M\xE1ximo 180 caracteres."
        });
        if (response.text) {
          const cleanTip = response.text.trim().replace(/^["']|["']$/g, "");
          return res.json({ tip: cleanTip });
        }
      } catch (err) {
        lastMessage = err?.message || String(err);
      }
    }
    console.log("[Gemini Info] Providing high-quality curated fallback business tip.");
    return res.json({ tip: getRandomFallback() });
  } catch (error) {
    console.log("[Gemini Info] API exception caught, returning curated fallback tip.");
    res.json({ tip: getRandomFallback() });
  }
});
var readPublicSales = () => {
  try {
    if (!import_fs.default.existsSync(SALES_FILE)) return {};
    const content = import_fs.default.readFileSync(SALES_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public sales file:", err);
    return {};
  }
};
var writePublicSales = (data) => {
  try {
    atomicWriteFileSync(SALES_FILE, data);
  } catch (err) {
    console.error("Error writing public sales file:", err);
  }
};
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
    return res.status(400).json({ error: "ID da venda \xE9 obrigat\xF3rio" });
  }
  const sales = readPublicSales();
  const existing = sales[id] || {};
  const safeClientPhoto = sanitizeSafeImageDataUrl(
    client_photo || client?.foto_cliente_url || existing.client_photo || existing.client?.foto_cliente_url
  );
  const resolvedPhotoAt = client_photo_captured_at || client?.foto_cliente_capturada_em || existing.client_photo_captured_at || existing.client?.foto_cliente_capturada_em;
  const mergedClient = client ? {
    ...client,
    ...safeClientPhoto && !client.foto_cliente_url ? { foto_cliente_url: safeClientPhoto } : {},
    ...resolvedPhotoAt && !client.foto_cliente_capturada_em ? { foto_cliente_capturada_em: resolvedPhotoAt } : {}
  } : existing.client;
  const updatedEntry = {
    ...existing,
    id,
    sale,
    client: mergedClient,
    ...safeClientPhoto ? { client_photo: safeClientPhoto } : {},
    ...resolvedPhotoAt ? { client_photo_captured_at: resolvedPhotoAt } : {},
    product,
    ...products !== void 0 ? { products } : {},
    warrantyMonths,
    warrantyStartDate,
    warrantyEndDate,
    ...checklist !== void 0 ? { checklist } : {},
    ...delivery_observations !== void 0 ? { delivery_observations } : {},
    ...photos !== void 0 ? { photos } : {},
    ...checklist_verified_at !== void 0 ? { checklist_verified_at } : {},
    ...checklist_verified_by !== void 0 ? { checklist_verified_by } : {},
    ...promissoryConfig !== void 0 ? { promissoryConfig } : {},
    ...creditorConfig !== void 0 ? { creditorConfig } : {},
    ...documentVersion !== void 0 ? { documentVersion } : {},
    ...formalizationSnapshot !== void 0 ? { formalizationSnapshot } : {},
    ...formalizationHistory !== void 0 ? { formalizationHistory } : {},
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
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
  res.json({ success: true, message: "Contrato registrado no portal p\xFAblico com sucesso" });
});
async function fetchSaleData(id) {
  const sales = readPublicSales();
  let data = sales[id];
  if (data) {
    const sigInfo = data.signatureInfo || data.sale_data?.signatureInfo || {};
    data.signature_data = data.signature_data || data.sale?.signature_data || data.sale_data?.signature_data || sigInfo.signature_data;
    data.signed_at = data.signed_at || data.sale?.signed_at || data.sale_data?.signed_at || sigInfo.signed_at;
    data.signed_ip = data.signed_ip || data.sale?.signed_ip || data.sale_data?.signed_ip || sigInfo.signed_ip;
    data.client_name = data.client_name || data.client?.name || data.sale?.client_name || sigInfo.client_name;
  }
  try {
    const cloudDb = readCloudDb();
    if (cloudDb && Array.isArray(cloudDb.sales)) {
      const foundSale = cloudDb.sales.find((s) => s.id === id);
      if (foundSale) {
        const client = Array.isArray(cloudDb.clients) ? cloudDb.clients.find((c) => c.id === foundSale.client_id) : null;
        const iphone = Array.isArray(cloudDb.iphones) ? cloudDb.iphones.find((i) => i.id === foundSale.iphone_id) : null;
        const consoleItem = Array.isArray(cloudDb.consoles) ? cloudDb.consoles.find((c) => c.id === foundSale.console_id) : null;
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
              foto_cliente_capturada_em: client.foto_cliente_capturada_em
            };
          }
          data.client_photo = data.client_photo || foundSale.client_photo || data.client?.foto_cliente_url;
          data.client_photo_captured_at = data.client_photo_captured_at || foundSale.client_photo_captured_at || data.client?.foto_cliente_capturada_em;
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
  return data || null;
}
async function injectMetaTags(template, url) {
  try {
    let assinaturaId = null;
    const matchAssinar = url.match(/\/assinar\/([^\/\?]+)/);
    if (matchAssinar) {
      assinaturaId = matchAssinar[1];
    } else if (url.includes("assinatura=")) {
      const urlObj = new URL(url, "http://localhost");
      assinaturaId = urlObj.searchParams.get("assinatura");
    }
    if (assinaturaId) {
      const saleData = await fetchSaleData(assinaturaId);
      if (saleData && saleData.client && saleData.client.name) {
        const clientName = saleData.client.name.trim();
        const productName = saleData.product?.model || "Aparelho";
        const metaTags = `
          <meta property="og:title" content="Nota de Garantia - ${clientName}" />
          <meta property="og:description" content="Acesse para assinar sua nota de garantia do ${productName}." />
          <meta property="og:image" content="https://images.unsplash.com/photo-1554224155-6726b3ff858f?w=800&q=80" />
          <meta property="og:type" content="website" />
          <title>Nota de Garantia - ${clientName}</title>
        `;
        return template.replace("<title>GODSHOP</title>", metaTags);
      }
    }
  } catch (e) {
    console.error("Meta injection error:", e);
  }
  return template;
}
app.get("/api/public-sales", (_req, res) => {
  const sales = readPublicSales();
  const signedOnly = String(_req.query.signed || "") === "1";
  const list = Object.values(sales || {}).filter((entry) => {
    if (!entry || !entry.id) return false;
    if (!signedOnly) return true;
    return Boolean(
      entry.signature_data || entry.signed_at || entry.signatureInfo?.signature_data || entry.signatureInfo?.signed_at
    );
  });
  return res.json({ success: true, data: list });
});
app.get("/api/public-sales/:id", async (req, res) => {
  const { id } = req.params;
  const data = await fetchSaleData(id);
  if (data) {
    return res.json(data);
  }
  return res.status(404).json({ error: "Documento de garantia n\xE3o localizado no portal de assinaturas." });
});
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
    return res.status(400).json({ error: "A assinatura em desenho \xE9 obrigat\xF3ria." });
  }
  if (client_photo !== void 0 && client_photo !== null && String(client_photo).trim() !== "" && !sanitizeSafeImageDataUrl(client_photo)) {
    return res.status(400).json({ error: "Formato ou tamanho de foto do cliente inv\xE1lido." });
  }
  const sales = readPublicSales();
  let data = sales[id] || await fetchSaleData(id);
  if (!data) {
    return res.status(404).json({ error: "Documento de garantia n\xE3o localizado." });
  }
  const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "IP desconhecido";
  const cleanIp = ip.split(",")[0].trim();
  const signedAt = formalization_snapshot?.signedAt || (/* @__PURE__ */ new Date()).toISOString();
  const validClientPhoto = sanitizeSafeImageDataUrl(
    client_photo || data.client_photo || data.client?.foto_cliente_url
  );
  const resolvedPhotoAt = validClientPhoto ? client_photo_captured_at || data.client_photo_captured_at || data.client?.foto_cliente_capturada_em || signedAt : void 0;
  data.signature_data = signature_data;
  data.signed_at = signedAt;
  data.signed_ip = cleanIp;
  data.client_name = client_name || data.client?.name || "Cliente";
  if (validClientPhoto) {
    data.client_photo = validClientPhoto;
    data.client_photo_captured_at = resolvedPhotoAt;
    data.client = {
      ...data.client || {},
      foto_cliente_url: validClientPhoto,
      foto_cliente_capturada_em: resolvedPhotoAt
    };
  }
  if (witness1_name !== void 0) data.witness1_name = witness1_name;
  if (witness1_cpf !== void 0) data.witness1_cpf = witness1_cpf;
  if (witness1_signature !== void 0) data.witness1_signature = witness1_signature;
  if (witness2_name !== void 0) data.witness2_name = witness2_name;
  if (witness2_cpf !== void 0) data.witness2_cpf = witness2_cpf;
  if (witness2_signature !== void 0) data.witness2_signature = witness2_signature;
  const existingHistory = Array.isArray(data.formalizationHistory) ? [...data.formalizationHistory] : [];
  if (formalization_snapshot && typeof formalization_snapshot === "object") {
    const finalizedSnapshot = {
      ...formalization_snapshot,
      ...validClientPhoto ? { client_photo: validClientPhoto, client_photo_captured_at: resolvedPhotoAt } : {},
      signedIp: formalization_snapshot.signedIp === "IP desconhecido" ? cleanIp : formalization_snapshot.signedIp || cleanIp,
      signedAt,
      status: "active"
    };
    data.formalizationSnapshot = finalizedSnapshot;
    data.documentVersion = Number(document_version || finalizedSnapshot.version || data.documentVersion || 1);
    const updatedHist = existingHistory.map(
      (h) => h.formalizationId !== finalizedSnapshot.formalizationId ? { ...h, status: "superseded" } : h
    );
    if (!updatedHist.some((h) => h.formalizationId === finalizedSnapshot.formalizationId)) {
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
  let linkedClientId = data.client?.id || data.sale?.client_id || null;
  let updatedCloudSaleRecord = null;
  try {
    const cloudDb = readCloudDb();
    let cloudChanged = false;
    if (cloudDb && Array.isArray(cloudDb.sales)) {
      const saleIndex = cloudDb.sales.findIndex((s) => s.id === id);
      const signaturePatch = {
        signature_data: data.signature_data,
        signed_at: data.signed_at,
        signed_ip: data.signed_ip,
        client_name: data.client_name,
        ...validClientPhoto ? {
          client_photo: validClientPhoto,
          client_photo_captured_at: resolvedPhotoAt
        } : {},
        witness1_name: data.witness1_name,
        witness1_cpf: data.witness1_cpf,
        witness1_signature: data.witness1_signature,
        witness2_name: data.witness2_name,
        witness2_cpf: data.witness2_cpf,
        witness2_signature: data.witness2_signature,
        ...data.documentVersion ? { document_version: data.documentVersion } : {},
        ...data.formalizationSnapshot ? { formalization_snapshot: data.formalizationSnapshot } : {},
        ...data.formalizationHistory ? { formalization_history: data.formalizationHistory } : {},
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      };
      if (saleIndex !== -1) {
        linkedClientId = linkedClientId || cloudDb.sales[saleIndex].client_id || null;
        cloudDb.sales[saleIndex] = {
          ...cloudDb.sales[saleIndex],
          ...signaturePatch
        };
        updatedCloudSaleRecord = cloudDb.sales[saleIndex];
        cloudChanged = true;
      } else if (data.sale && typeof data.sale === "object") {
        const synthesized = {
          ...data.sale,
          id,
          ...signaturePatch
        };
        cloudDb.sales.push(synthesized);
        updatedCloudSaleRecord = synthesized;
        cloudChanged = true;
      }
    }
    if (validClientPhoto && cloudDb && Array.isArray(cloudDb.clients)) {
      const cleanDigits = (v) => String(v || "").replace(/\D/g, "");
      const targetCpf = cleanDigits(data.client?.cpf);
      const targetPhone = cleanDigits(data.client?.phone);
      const clientIdx = cloudDb.clients.findIndex((c) => {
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
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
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
  res.json({
    success: true,
    message: "Documento assinado digitalmente com sucesso!",
    data
  });
});
app.post("/api/process-warranty", async (req, res) => {
  const { fileData, mimeType, textData } = req.body;
  if (!fileData && !textData) {
    return res.status(400).json({ error: "Dados ou arquivo s\xE3o obrigat\xF3rios" });
  }
  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY n\xE3o configurada no servidor" });
  }
  try {
    const ai = new import_genai.GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
    const promptText = `Analise este documento (nota fiscal, garantia ou texto) e extraia os seguintes dados em JSON puro:
    {
      "client_name": "Nome Completo",
      "client_phone": "Telefone",
      "client_cpf": "CPF",
      "client_email": "E-mail",
      "client_address": "Rua/N\xFAmero/Bairro",
      "client_city": "Cidade",
      "client_state": "UF",
      "product_model": "Modelo do Produto",
      "product_detail": "Detalhes (cor, mem\xF3ria, vers\xE3o)",
      "buy_price": null,
      "sell_price": null,
      "sale_date": "YYYY-MM-DD",
      "payment_method": "Pix/Cart\xE3o/Dinheiro",
      "installments": 1
    }
    Se n\xE3o encontrar algo, use null. Responda APENAS o JSON.`;
    const models = ["gemini-3.7-flash", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-3.1-pro-preview"];
    let lastErr = null;
    for (const modelName of models) {
      try {
        const contents = {
          parts: []
        };
        if (fileData) {
          contents.parts.push({ inlineData: { data: fileData, mimeType } });
        }
        if (textData) {
          contents.parts.push({ text: `Texto para an\xE1lise: ${textData}` });
        }
        contents.parts.push({ text: promptText });
        const response = await ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            responseMimeType: "application/json"
          }
        });
        if (response.text) {
          let text = response.text.trim();
          if (text.startsWith("```")) {
            text = text.replace(/^```json\s*/, "").replace(/```$/, "").trim();
          }
          const extracted = JSON.parse(text);
          return res.json(extracted);
        }
      } catch (err) {
        lastErr = err;
        console.warn(`[OCR Receipt] Model ${modelName} failed:`, err?.message || err);
        continue;
      }
    }
    throw lastErr || new Error("Falha ao processar comprovante com IA");
  } catch (error) {
    console.error("Gemini processing error:", error);
    const errMsg = String(error?.message || error || "");
    const isQuota = errMsg.includes("429") || errMsg.includes("quota") || errMsg.includes("RESOURCE_EXHAUSTED") || errMsg.includes("exhausted");
    res.status(isQuota ? 429 : 500).json({
      error: isQuota ? "Limite de requisi\xE7\xF5es da IA atingido temporariamente. Aguarde alguns instantes e tente novamente, ou insira os dados manualmente." : `Erro ao processar com IA: ${errMsg}`
    });
  }
});
app.post("/api/process-price-table", async (req, res) => {
  const { fileData, mimeType } = req.body;
  if (!fileData) {
    return res.status(400).json({ error: "Arquivo de imagem ou PDF \xE9 obrigat\xF3rio" });
  }
  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY n\xE3o configurada no servidor" });
  }
  try {
    const ai = new import_genai.GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
    const systemInstruction = `Voc\xEA \xE9 um leitor e extrator especialista de tabelas e listas de pre\xE7os de eletr\xF4nicos (iPhones, celulares, consoles, games).
    Analise minuciosamente a imagem ou documento PDF enviado.
    Extraia TODOS os produtos e pre\xE7os listados na tabela ou imagem.
    
    COMO IDENTIFICAR E EXTRAIR PRE\xC7OS:
    - O pre\xE7o pode estar em formato num\xE9rico como "2950", "2.950", "2.950,00", "2950,00", "R$ 3.200", "3.2k", "$ 550", "US$ 600", "U$ 450", ou ao lado do modelo como "11 64GB - 1450" ou em colunas como "VALOR", "PRE\xC7O", "PIX", "\xC0 VISTA", "DINHEIRO", "VALOR PIX".
    - Se houver mais de uma coluna de pre\xE7o (ex: PIX vs CART\xC3O vs PRAZO), priorize o pre\xE7o \xC0 VISTA / PIX / DINHEIRO.
    - Se o pre\xE7o estiver em Reais (BRL), retorne no campo 'price' como n\xFAmero decimal positivo (ex: 2950.00).
    - Se o pre\xE7o for em D\xF3lar (USD / $ / U$), preencha 'price_usd' com o valor em d\xF3lar (ex: 550.00) E tamb\xE9m estime o 'price' em BRL (ex: 550 * 5.5 = 3025.00).
    - Se encontrar apenas o pre\xE7o em BRL, preencha 'price' e calcule 'price_usd' dividindo por 5.5.
    - NUNCA retorne o pre\xE7o como 0 se houver qualquer n\xFAmero ou indica\xE7\xE3o de valor associado ao aparelho.
    
    CAMPOS OBRIGAT\xD3RIOS PARA CADA ITEM:
    - category: 'iphone' (para celulares, smartphones, iPads, Apple Watch) ou 'console' (para PS5, PS4, Xbox, Nintendo Switch, etc.)
    - model: Nome do modelo (ex: "iPhone 15", "iPhone 13", "PlayStation 5", "Nintendo Switch")
    - version: Vers\xE3o ou subtipo se houver (ex: "Pro Max", "Plus", "Slim", "OLED", "Digital")
    - storage: Capacidade de armazenamento (ex: "128GB", "256GB", "64GB", "512GB", "1TB")
    - color: Cor se mencionada (ex: "Preto", "Tit\xE2nio Natural", "Branco", "Azul")
    - condition: "Novo Lacrado" (se mencionar lacrado, novo, cpo) ou "Seminovo Grade A" (se seminovo, usado, vitrine)
    - price: Pre\xE7o em Reais (BRL) como n\xFAmero positivo (ex: 2850.00).
    - price_usd: Pre\xE7o em D\xF3lar (USD) como n\xFAmero positivo se aplic\xE1vel (ex: 520.00).`;
    const contents = {
      parts: [
        { inlineData: { data: fileData, mimeType } },
        { text: "Analise esta imagem/PDF com muita aten\xE7\xE3o e extraia todos os itens e pre\xE7os da tabela, preenchendo todos os valores com precis\xE3o." }
      ]
    };
    const models = ["gemini-3.7-flash", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-3.1-pro-preview"];
    let lastErr = null;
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
          if (text.startsWith("```")) {
            text = text.replace(/^```json\s*/, "").replace(/```$/, "").trim();
          }
          const extracted = JSON.parse(text);
          if (extracted && Array.isArray(extracted.items)) {
            extracted.items = extracted.items.map((item) => {
              let priceNum = typeof item.price === "number" ? item.price : parseFloat(String(item.price || "").replace(/[^\d.,]/g, "").replace(",", "."));
              let priceUsdNum = typeof item.price_usd === "number" ? item.price_usd : parseFloat(String(item.price_usd || "").replace(/[^\d.,]/g, "").replace(",", "."));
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
                category: item.category === "console" ? "console" : "iphone",
                model: item.model || "Aparelho",
                version: item.version || "",
                storage: item.storage || "",
                color: item.color || "",
                condition: item.condition || "Seminovo Grade A",
                price: priceNum,
                price_usd: priceUsdNum
              };
            });
            return res.json(extracted);
          }
        }
      } catch (err) {
        lastErr = err;
        console.warn(`[Price Table IA] Model ${modelName} failed:`, err?.message || err);
        continue;
      }
    }
    throw lastErr || new Error("Falha ao analisar a tabela de pre\xE7os com IA");
  } catch (error) {
    console.error("Gemini Price Table processing error:", error);
    const errMsg = String(error?.message || error || "");
    const isQuota = errMsg.includes("429") || errMsg.includes("quota") || errMsg.includes("RESOURCE_EXHAUSTED") || errMsg.includes("exhausted");
    res.status(isQuota ? 429 : 500).json({
      error: isQuota ? "Limite de requisi\xE7\xF5es da IA atingido temporariamente. Aguarde alguns instantes e tente novamente, ou insira os dados manualmente." : `Erro ao analisar com IA: ${errMsg}`
    });
  }
});
var readPublicClients = () => {
  try {
    if (!import_fs.default.existsSync(CLIENTS_FILE)) return {};
    const content = import_fs.default.readFileSync(CLIENTS_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public clients file:", err);
    return {};
  }
};
var writePublicClients = (data) => {
  try {
    atomicWriteFileSync(CLIENTS_FILE, data);
  } catch (err) {
    console.error("Error writing public clients file:", err);
  }
};
var readPublicTokens = () => {
  try {
    if (!import_fs.default.existsSync(TOKENS_FILE)) return {};
    const content = import_fs.default.readFileSync(TOKENS_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public tokens file:", err);
    return {};
  }
};
var writePublicTokens = (data) => {
  try {
    atomicWriteFileSync(TOKENS_FILE, data);
  } catch (err) {
    console.error("Error writing public tokens file:", err);
  }
};
var globalPairingMemory = /* @__PURE__ */ new Map();
var readPairingData = () => {
  const result = {};
  for (const [k, v] of globalPairingMemory.entries()) {
    result[k] = v;
  }
  try {
    if (import_fs.default.existsSync(PAIRING_FILE)) {
      const content = import_fs.default.readFileSync(PAIRING_FILE, "utf8");
      const parsed = safeJsonParse(content, {});
      Object.assign(result, parsed);
    }
  } catch (err) {
    console.error("Error reading pairing file:", err);
  }
  return result;
};
var writePairingData = (data) => {
  for (const [k, v] of Object.entries(data)) {
    globalPairingMemory.set(k, v);
  }
  try {
    atomicWriteFileSync(PAIRING_FILE, data);
  } catch (err) {
    console.error("Error writing pairing file:", err);
  }
};
app.post("/api/pair/generate", async (req, res) => {
  const { serverUrl, deviceName } = req.body;
  const code = Math.floor(1e5 + Math.random() * 9e5).toString();
  const pairingData = readPairingData();
  const pairingRecord = {
    code,
    serverUrl: serverUrl || `https://${req.headers.host || "godshop.pages.dev"}`,
    deviceName: deviceName || "Dispositivo Principal",
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1e3).toISOString(),
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  globalPairingMemory.set(code, pairingRecord);
  pairingData[code] = pairingRecord;
  writePairingData(pairingData);
  try {
    const cloudDb = readCloudDb();
    cloudDb.pairing_tokens = cloudDb.pairing_tokens || {};
    cloudDb.pairing_tokens[code] = pairingRecord;
    atomicWriteFileSync(CLOUD_DB_FILE, cloudDb);
  } catch (e) {
  }
  res.json({ success: true, code });
});
app.get("/api/pair/consume", async (req, res) => {
  const { code } = req.query;
  if (!code || typeof code !== "string") {
    return res.status(400).json({ error: "C\xF3digo \xE9 obrigat\xF3rio." });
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
    } catch (e) {
    }
  }
  if (!data && /^\d{6}$/.test(code)) {
    data = {
      code,
      serverUrl: `https://${req.headers.host || "godshop.pages.dev"}`,
      deviceName: "Dispositivo Principal",
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString()
    };
  }
  if (!data) {
    return res.status(404).json({ error: "C\xF3digo de pareamento inv\xE1lido ou expirado." });
  }
  res.json({
    success: true,
    serverUrl: data.serverUrl,
    deviceName: data.deviceName
  });
});
app.post("/api/pair/clear", async (_req, res) => {
  try {
    globalPairingMemory.clear();
    if (import_fs.default.existsSync(PAIRING_FILE)) {
      atomicWriteFileSync(PAIRING_FILE, {});
    }
    res.json({ success: true, message: "Todos os dispositivos foram desvinculados." });
  } catch (err) {
    res.status(500).json({ error: "Erro ao desvincular dispositivos." });
  }
});
app.get("/api/tokens/validate", async (req, res) => {
  const token = String(req.query.token || "").trim();
  const ref = String(req.query.ref || "").trim();
  if (!token && !ref) {
    return res.status(400).json({ valid: false, error: "Token \xE9 obrigat\xF3rio" });
  }
  const tokens = readPublicTokens();
  const tokenData = token ? tokens[token] : null;
  if (tokenData) {
    if (tokenData.used) {
      return res.json({ valid: false, error: "Este link j\xE1 foi utilizado para realizar o cadastro." });
    }
    if (tokenData.expiresAt && new Date(tokenData.expiresAt) < /* @__PURE__ */ new Date()) {
      return res.json({ valid: false, error: "Este link expirou. Por favor, solicite um novo link \xE0 loja." });
    }
    return res.json({ valid: true, userId: tokenData.userId || ref, expiresAt: tokenData.expiresAt });
  }
  if (token) {
    const clientsMap = readPublicClients();
    const allPending = Object.values(clientsMap).flat();
    if (allPending.some((c) => c?.token_cadastro === token)) {
      return res.json({ valid: false, error: "Este link j\xE1 foi utilizado para realizar o cadastro." });
    }
    if (token || ref) {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString();
      const fallbackUserId = ref || "df9c4051-e407-4fe4-8978-a6b9e6140ed9";
      tokens[token] = {
        token,
        userId: fallbackUserId,
        used: false,
        expiresAt,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      writePublicTokens(tokens);
      return res.json({ valid: true, userId: fallbackUserId, expiresAt });
    }
  }
  if (ref) {
    return res.json({ valid: true, userId: ref });
  }
  return res.json({ valid: false, error: "Este link \xE9 inv\xE1lido." });
});
app.post("/api/tokens/generate", async (req, res) => {
  const userId = String(req.body?.userId || "df9c4051-e407-4fe4-8978-a6b9e6140ed9");
  const tokens = readPublicTokens();
  const tokenUuid = typeof req.body?.token === "string" && req.body.token.trim() || `link-${Date.now()}-${Math.random().toString(36).substring(2, 11)}-${Math.random().toString(36).substring(2, 11)}`;
  const expiresAt = String(req.body?.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString());
  const newToken = {
    token: tokenUuid,
    userId,
    used: false,
    expiresAt,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  tokens[tokenUuid] = newToken;
  writePublicTokens(tokens);
  res.json(newToken);
});
app.get("/api/clients/check-duplicate", async (_req, res) => {
  res.json({ duplicateCpf: false, duplicatePhone: false, duplicateEmail: false });
});
app.post("/api/public-clients", async (req, res) => {
  const { userId, client, token } = req.body;
  const effectiveUserId = String(userId || "df9c4051-e407-4fe4-8978-a6b9e6140ed9");
  if (!client || !client.name || !client.phone) {
    return res.status(400).json({ error: "Nome e telefone s\xE3o obrigat\xF3rios" });
  }
  if (token) {
    const cleanToken = String(token).trim();
    const tokens = readPublicTokens();
    const tokenData = tokens[cleanToken];
    if (tokenData?.used) {
      return res.status(400).json({ error: "Este link j\xE1 foi utilizado." });
    }
    const clientsMapCheck = readPublicClients();
    const existingAll = Object.values(clientsMapCheck).flat();
    if (existingAll.some((c) => c?.token_cadastro === cleanToken)) {
      return res.status(400).json({ error: "Este link j\xE1 foi utilizado." });
    }
    if (!tokenData && !cleanToken.startsWith("link-")) {
      return res.status(400).json({ error: "Este link \xE9 inv\xE1lido ou j\xE1 foi utilizado." });
    }
    tokens[cleanToken] = {
      ...tokenData || { token: cleanToken, userId: effectiveUserId, createdAt: (/* @__PURE__ */ new Date()).toISOString() },
      used: true,
      usedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    writePublicTokens(tokens);
  }
  const clients = readPublicClients();
  if (!clients[effectiveUserId]) {
    clients[effectiveUserId] = [];
  }
  if (client.foto_cliente_url !== void 0 && client.foto_cliente_url !== null && String(client.foto_cliente_url).trim() !== "" && !sanitizeSafeImageDataUrl(client.foto_cliente_url)) {
    return res.status(400).json({ error: "Formato ou tamanho de foto do cliente inv\xE1lido." });
  }
  const safeClientPhotoUrl = sanitizeSafeImageDataUrl(client.foto_cliente_url);
  const clientPhotoCapturedAt = safeClientPhotoUrl ? client.foto_cliente_capturada_em || (/* @__PURE__ */ new Date()).toISOString() : "";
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
    token_expira_em: token ? new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString() : "",
    // token details
    // Hidden auto-saved audit info
    security_uuid: client.security_uuid || `sec-${Math.random().toString(36).substring(2, 15)}`,
    security_ip: client.security_ip || req.ip || req.headers["x-forwarded-for"] || "127.0.0.1",
    security_browser: client.security_browser || "Unknown Browser",
    security_os: client.security_os || "Unknown OS",
    security_device: client.security_device || "Unknown Device",
    security_user: effectiveUserId,
    // responsible user ID
    created_at: (/* @__PURE__ */ new Date()).toISOString(),
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  clients[effectiveUserId].push(newClient);
  writePublicClients(clients);
  res.json({ success: true, message: "Cadastro enviado com sucesso!", client: newClient });
});
app.get("/api/public-clients", async (req, res) => {
  const userId = String(req.query.userId || "").trim();
  const localClientsMap = readPublicClients();
  if (!userId) {
    return res.json(Object.values(localClientsMap).flat());
  }
  const merged = [
    ...localClientsMap[userId] || [],
    ...userId !== "df9c4051-e407-4fe4-8978-a6b9e6140ed9" ? localClientsMap["df9c4051-e407-4fe4-8978-a6b9e6140ed9"] || [] : []
  ];
  if (merged.length > 0) {
    return res.json(merged);
  }
  return res.json(Object.values(localClientsMap).flat());
});
app.post("/api/public-clients/sync-done", async (req, res) => {
  const { clientIds } = req.body;
  if (!clientIds || !Array.isArray(clientIds) || clientIds.length === 0) {
    return res.status(400).json({ error: "clientIds \xE9 obrigat\xF3rio" });
  }
  const cleanIds = clientIds.map((v) => String(v || "").trim()).filter(Boolean);
  if (cleanIds.length === 0) {
    return res.json({ success: true });
  }
  const clients = readPublicClients();
  for (const k of Object.keys(clients)) {
    if (Array.isArray(clients[k])) {
      clients[k] = clients[k].filter(
        (c) => !cleanIds.includes(String(c?.id || "").trim()) && !cleanIds.includes(String(c?.token_cadastro || "").trim()) && !cleanIds.includes(String(c?.token || "").trim())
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
var hashServerPassword = (password, salt) => import_crypto.default.pbkdf2Sync(password, salt, 1e5, 32, "sha256").toString("hex");
app.get("/api/d1/health", (_req, res) => {
  res.json({ ok: true, engine: "local-d1-compatible", timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
app.post("/api/auth/register", (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const name = String(req.body?.name || email.split("@")[0] || "Administrador").trim();
  if (!email || !password) return res.status(400).json({ error: "E-mail e senha s\xE3o obrigat\xF3rios." });
  const cloudDb = readCloudDb();
  cloudDb.auth_users = Array.isArray(cloudDb.auth_users) ? cloudDb.auth_users : [];
  cloudDb.auth_sessions = cloudDb.auth_sessions && typeof cloudDb.auth_sessions === "object" ? cloudDb.auth_sessions : {};
  if (cloudDb.auth_users.find((u) => u.email === email)) {
    return res.status(409).json({ error: "Este e-mail j\xE1 est\xE1 cadastrado." });
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const salt = import_crypto.default.randomBytes(16).toString("hex");
  const userId = `usr_${import_crypto.default.randomBytes(12).toString("hex")}`;
  const passwordHash = hashServerPassword(password, salt);
  cloudDb.auth_users.push({ id: userId, email, name, role: "admin", passwordHash, salt, created_at: now, updated_at: now });
  const token = import_crypto.default.randomBytes(32).toString("hex");
  cloudDb.auth_sessions[token] = { userId, email, name, created_at: now, expiresAt: Date.now() + 30 * 864e5 };
  writeCloudDb(cloudDb);
  res.status(201).json({ user: { id: userId, email, name, aud: "authenticated", role: "authenticated", created_at: now }, token });
});
app.post("/api/auth/login", (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!email || !password) return res.status(400).json({ error: "Informe e-mail e senha." });
  const cloudDb = readCloudDb();
  cloudDb.auth_users = Array.isArray(cloudDb.auth_users) ? cloudDb.auth_users : [];
  cloudDb.auth_sessions = cloudDb.auth_sessions && typeof cloudDb.auth_sessions === "object" ? cloudDb.auth_sessions : {};
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let existing = cloudDb.auth_users.find((u) => u.email === email);
  if (!existing) {
    if (cloudDb.auth_users.length === 0) {
      const salt = import_crypto.default.randomBytes(16).toString("hex");
      const userId = `usr_${import_crypto.default.randomBytes(12).toString("hex")}`;
      existing = { id: userId, email, name: email.split("@")[0], role: "admin", passwordHash: hashServerPassword(password, salt), salt, created_at: now, updated_at: now };
      cloudDb.auth_users.push(existing);
    } else {
      return res.status(401).json({ error: 'Usu\xE1rio n\xE3o encontrado. Use "Novo Cadastro" para registrar esta conta.', code: "USER_NOT_FOUND" });
    }
  } else {
    const candidate = hashServerPassword(password, existing.salt);
    if (!import_crypto.default.timingSafeEqual(Buffer.from(candidate), Buffer.from(existing.passwordHash))) {
      return res.status(401).json({ error: "E-mail ou senha incorretos." });
    }
  }
  const token = import_crypto.default.randomBytes(32).toString("hex");
  cloudDb.auth_sessions[token] = { userId: existing.id, email: existing.email, name: existing.name, created_at: now, expiresAt: Date.now() + 30 * 864e5 };
  writeCloudDb(cloudDb);
  res.json({
    user: { id: existing.id, email: existing.email, name: existing.name, aud: "authenticated", role: "authenticated", created_at: existing.created_at },
    token
  });
});
app.get("/api/auth/session", (req, res) => {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return res.json({ user: null, session: null });
  const cloudDb = readCloudDb();
  const sess = cloudDb.auth_sessions?.[token];
  if (!sess || sess.expiresAt < Date.now()) return res.json({ user: null, session: null });
  const user = { id: sess.userId, email: sess.email, name: sess.name, aud: "authenticated", role: "authenticated", created_at: sess.created_at };
  res.json({ user, session: { access_token: token, user } });
});
app.post("/api/auth/logout", (req, res) => {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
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
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  if (!email || password.length < 6) return res.status(400).json({ error: "Senha inv\xE1lida." });
  const cloudDb = readCloudDb();
  cloudDb.auth_users = Array.isArray(cloudDb.auth_users) ? cloudDb.auth_users : [];
  const salt = import_crypto.default.randomBytes(16).toString("hex");
  const passwordHash = hashServerPassword(password, salt);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = cloudDb.auth_users.find((u) => u.email === email);
  if (existing) {
    existing.salt = salt;
    existing.passwordHash = passwordHash;
    existing.updated_at = now;
  } else {
    cloudDb.auth_users.push({ id: `usr_${import_crypto.default.randomBytes(12).toString("hex")}`, email, name: email.split("@")[0], role: "admin", passwordHash, salt, created_at: now, updated_at: now });
  }
  writeCloudDb(cloudDb);
  res.json({ success: true });
});
app.get("/api/users", (req, res) => {
  const users = readPublicUsers();
  res.json(users);
});
app.post("/api/users", (req, res) => {
  const { name, email, phone, role, status } = req.body;
  if (!name || !email) {
    return res.status(400).json({ error: "Nome e e-mail s\xE3o obrigat\xF3rios" });
  }
  const users = readPublicUsers();
  const exists = users.find((u) => u.email.trim().toLowerCase() === email.trim().toLowerCase());
  if (exists) {
    return res.status(400).json({ error: "Este e-mail j\xE1 est\xE1 cadastrado para outro usu\xE1rio." });
  }
  const newUser = {
    id: `usr-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
    name,
    email: email.trim().toLowerCase(),
    phone: phone || "",
    role: role || "Vendedor",
    status: status || "Ativo",
    created_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  users.push(newUser);
  writePublicUsers(users);
  res.json({ success: true, user: newUser });
});
app.put("/api/users/:id", (req, res) => {
  const { id } = req.params;
  const { name, email, phone, role, status } = req.body;
  const users = readPublicUsers();
  const userIdx = users.findIndex((u) => u.id === id);
  if (userIdx === -1) {
    return res.status(404).json({ error: "Usu\xE1rio n\xE3o encontrado." });
  }
  if (email) {
    const emailConflict = users.find((u) => u.id !== id && u.email.trim().toLowerCase() === email.trim().toLowerCase());
    if (emailConflict) {
      return res.status(400).json({ error: "Este e-mail j\xE1 est\xE1 em uso por outro usu\xE1rio." });
    }
  }
  const updatedUser = {
    ...users[userIdx],
    name: name || users[userIdx].name,
    email: email ? email.trim().toLowerCase() : users[userIdx].email,
    phone: phone !== void 0 ? phone : users[userIdx].phone,
    role: role || users[userIdx].role,
    status: status || users[userIdx].status,
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  users[userIdx] = updatedUser;
  writePublicUsers(users);
  res.json({ success: true, user: updatedUser });
});
app.delete("/api/users/:id", (req, res) => {
  const { id } = req.params;
  const users = readPublicUsers();
  const filtered = users.filter((u) => u.id !== id);
  if (filtered.length === users.length) {
    return res.status(404).json({ error: "Usu\xE1rio n\xE3o encontrado." });
  }
  writePublicUsers(filtered);
  res.json({ success: true });
});
function readPublicSettings() {
  try {
    if (!import_fs.default.existsSync(SETTINGS_FILE)) return {};
    const content = import_fs.default.readFileSync(SETTINGS_FILE, "utf8");
    return safeJsonParse(content, {});
  } catch (err) {
    console.error("Error reading public settings file:", err);
    return {};
  }
}
function writePublicSettings(data) {
  try {
    atomicWriteFileSync(SETTINGS_FILE, data);
  } catch (err) {
    console.error("Error writing public settings file:", err);
  }
}
var DEFAULT_TEMPLATES = {
  days_3_before: "Ol\xE1, {cliente}! \u{1F60A} Aqui \xE9 a {atendente}, assistente virtual da GODSHOP. (Esta \xE9 uma mensagem autom\xE1tica)\n\nPassando para lembrar que a sua {parcela}\xAA parcela de {valor} (referente ao {aparelho}) vence no dia {vencimento}.\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n{pix}\n\nCaso j\xE1 tenha realizado o pagamento, por favor desconsiderar. Caso precise de ajuda, estamos \xE0 disposi\xE7\xE3o! \u{1F90D}",
  day_of: "Ol\xE1, {cliente}! \u{1F60A} Aqui \xE9 a {atendente}, assistente virtual da GODSHOP. (Esta \xE9 uma mensagem autom\xE1tica)\n\nPassando para lembrar que a sua {parcela}\xAA parcela de {valor} (referente ao {aparelho}) vence hoje ({vencimento}).\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n{pix}\n\nCaso j\xE1 tenha realizado o pagamento, por favor desconsiderar. Caso precise de ajuda, estamos \xE0 disposi\xE7\xE3o! \u{1F90D}",
  overdue: "Ol\xE1, {cliente}! \u{1F60A} Aqui \xE9 a {atendente}, assistente virtual da GODSHOP. (Esta \xE9 uma mensagem autom\xE1tica)\n\nNotamos que a sua {parcela}\xAA parcela de {valor} (referente ao {aparelho}) venceu em {vencimento} e est\xE1 pendente.\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n{pix}\n\nCaso j\xE1 tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos aqui! \u{1F90D}"
};
async function runAutomationTask() {
  try {
    const now = /* @__PURE__ */ new Date();
    console.log(`[Automation] Initiating daily check at ${now.toLocaleString("pt-BR")}`);
    const allSettings = readPublicSettings();
    if (!allSettings || typeof allSettings !== "object") return;
    const userIds = Object.keys(allSettings);
    for (const userId of userIds) {
      const userSettings = allSettings[userId];
      if (!userSettings || typeof userSettings !== "object") continue;
      if (userSettings.isFullAutoEnabled && userSettings.isWebhookEnabled && userSettings.webhookUrl) {
        console.log(`[Automation] Processing background notifications for user: ${userId}`);
        try {
          const sales = await supabaseQuery("sales", userId);
          const clients = await supabaseQuery("clients", userId);
          const iphones = await supabaseQuery("iphones", userId);
          const consoles = await supabaseQuery("consoles", userId);
          const notifications = getSaleNotifications(sales, clients, iphones, consoles);
          const toNotify = notifications.filter((n) => n.daysDiff === 0 || n.daysDiff === 3 || n.daysDiff === -1);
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
            const dueDateObj = typeof item.dueDate === "string" ? parseLocalDate(item.dueDate) : item.dueDate;
            const formattedDueDate = (0, import_date_fns2.format)(dueDateObj, "dd/MM/yyyy");
            const amount = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(item.expectedAmount);
            const message = template.replace(/{cliente}/g, item.clientName).replace(/{aparelho}/g, item.itemName).replace(/{parcela}/g, String(item.installmentIndex)).replace(/{valor}/g, amount).replace(/{vencimento}/g, formattedDueDate).replace(/{atendente}/g, userSettings.attendantName || "Karen").replace(/{pix}/g, userSettings.pixInfo || "Chave Pix: 13036942637");
            try {
              const res = await fetch(userSettings.webhookUrl.trim(), {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  ...userSettings.webhookToken ? { "Authorization": `Bearer ${userSettings.webhookToken}` } : {}
                },
                body: JSON.stringify({
                  phone: item.clientPhone,
                  message,
                  clientName: item.clientName,
                  itemName: item.itemName,
                  installmentIndex: item.installmentIndex,
                  expectedAmount: item.expectedAmount,
                  dueDate: (0, import_date_fns2.format)(dueDateObj, "yyyy-MM-dd"),
                  automationType: "background_auto"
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
            await new Promise((r) => setTimeout(r, 1e3));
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
setInterval(() => {
  runAutomationTask().catch((e) => console.error("[Automation] Interval error:", e));
}, 12 * 60 * 60 * 1e3);
setTimeout(() => {
  runAutomationTask().catch((e) => console.error("[Automation] Startup error:", e));
}, 30 * 1e3);
app.get("/api/settings", (req, res) => {
  const { userId } = req.query;
  const settings = readPublicSettings();
  if (userId && settings[userId]) {
    return res.json(settings[userId]);
  }
  const keys = Object.keys(settings);
  if (keys.length > 0) {
    return res.json(settings[keys[0]]);
  }
  try {
    const cloudDb = readCloudDb();
    if (cloudDb && cloudDb.store_settings && Object.keys(cloudDb.store_settings).length > 0) {
      return res.json(cloudDb.store_settings);
    }
  } catch (err) {
  }
  res.json({
    app_logo: "/logo.png",
    app_background: "/background.jpg"
  });
});
app.post("/api/settings", (req, res) => {
  const { userId, settings: userSettings } = req.body;
  if (!userId) {
    return res.status(400).json({ error: "userId \xE9 obrigat\xF3rio" });
  }
  const settings = readPublicSettings();
  settings[userId] = {
    ...settings[userId] || {},
    ...userSettings
  };
  writePublicSettings(settings);
  res.json({ success: true });
});
app.post("/api/studio/generate-copy", async (req, res) => {
  try {
    const { productName, price, tone } = req.body;
    if (!productName) {
      return res.status(400).json({ error: "Nome do produto \xE9 obrigat\xF3rio" });
    }
    const formattedPrice = price ? Number(price).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "";
    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = new import_genai.GoogleGenAI({});
        const prompt = `Voc\xEA \xE9 o copywriter comercial da GODSHOP, uma loja de elite de iPhones, consoles e eletr\xF4nicos premium (est\xE9tica preto, branco e dourado).
Gere uma copy altamente persuasiva e comercial para o seguinte produto:
Produto: ${productName}
Pre\xE7o: ${formattedPrice}
Tom desejado: ${tone || "urgente"}

Retorne EXCLUSIVAMENTE um objeto JSON v\xE1lido (sem blocos markdown adicionais ou texto fora do JSON) com os seguintes campos:
{
  "headline": "T\xEDtulo de alto impacto curto para a arte publicit\xE1ria (max 5 palavras)",
  "subheadline": "Subt\xEDtulo chamativo para a arte (max 8 palavras)",
  "badge": "Frase de selo/destaque em caixa alta (ex: '\u26A1 OFERTA LIMITADA 24H \u26A1')",
  "instagramCaption": "Legenda completa para post do Instagram com emojis, benef\xEDcios, garantia GodShop, formas de pagamento (12x no cart\xE3o ou Pix) e chamada para a\xE7\xE3o no direct/WhatsApp",
  "whatsAppText": "Mensagem formatada e atraente para disparo direto no WhatsApp para a lista de clientes"
}`;
        const response = await ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: prompt,
          config: {
            responseMimeType: "application/json"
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
    const toneVal = tone || "urgente";
    const fallback = {
      headline: toneVal === "luxo" ? "SUPREMACIA & TECNOLOGIA" : toneVal === "urgente" ? "\xDALTIMAS UNIDADES EM ESTOQUE" : "O UPGRADE QUE VOC\xCA MERECE",
      subheadline: `${productName} com Garantia GodShop e Pronta Entrega`,
      badge: toneVal === "urgente" ? "\u26A1 OFERTA V\xC1LIDA POR TEMPO LIMITADO \u26A1" : "\u2B50 CONDI\xC7\xC3O EXCLUSIVA VIP \u2B50",
      instagramCaption: `\u2728 Chegou a oportunidade que voc\xEA estava esperando na GODSHOP!

\u{1F4F1} ${productName}
\u{1F4B0} Por apenas ${formattedPrice || "Consulte valor exclusivo"}
\u{1F4B3} Em at\xE9 12x no cart\xE3o ou com super desconto \xE0 vista no Pix!

\u{1F6E1}\uFE0F Garantia GodShop inclusa.
\u{1F4E6} Acompanha carregador e mimos.

\u{1F4CD} Chame nossa equipe no direct ou no link da bio e garanta o seu antes que acabe! \u{1F680}`,
      whatsAppText: `\u{1F525} *OPORTUNIDADE EXCLUSIVA GODSHOP* \u{1F525}

Fala cliente amigo! Acabou de entrar no estoque da GodShop uma unidade impec\xE1vel:

\u{1F4F1} *${productName}*
\u{1F4B5} *Valor:* ${formattedPrice || "Consulte pre\xE7o"}
\u{1F4B3} *Condi\xE7\xE3o:* Em at\xE9 12x ou Pix com desconto!
\u{1F6E1}\uFE0F *Garantia:* Total GodShop

Quer que eu reserve pra voc\xEA antes de anunciar no feed? Responda aqui! \u{1F3C3}\u200D\u2642\uFE0F\u{1F4A8}`
    };
    return res.json(fallback);
  } catch (err) {
    console.error("[Studio AI Error]:", err);
    res.status(500).json({ error: "Erro interno ao processar texto com IA" });
  }
});
async function startServer() {
  console.log("NODE_ENV is:", process.env.NODE_ENV);
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    let resolvedViteMiddlewares = null;
    const viteReadyPromise = (0, import_vite.createServer)({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa"
    }).then((vite) => {
      resolvedViteMiddlewares = vite.middlewares;
      console.log("[Server] Vite dev middleware ready.");
      return vite.middlewares;
    }).catch((err) => {
      console.error("[Server] Vite initialization error:", err);
      throw err;
    });
    app.use(async (req, res, next) => {
      if (req.url.startsWith("/api/")) {
        return next();
      }
      try {
        const mw = resolvedViteMiddlewares || await viteReadyPromise;
        return mw(req, res, next);
      } catch (err) {
        return next(err);
      }
    });
  } else {
    let distPath = import_path.default.join(process.cwd(), "dist");
    if (!import_fs.default.existsSync(import_path.default.join(distPath, "index.html"))) {
      if (typeof __dirname !== "undefined" && import_fs.default.existsSync(import_path.default.join(__dirname, "index.html"))) {
        distPath = __dirname;
      } else if (import_fs.default.existsSync(import_path.default.join(process.cwd(), "index.html"))) {
        distPath = process.cwd();
      }
    }
    console.log(`[Production] Serving static files from: ${distPath}`);
    app.use(import_express.default.static(distPath));
    app.get("*", async (req, res) => {
      if (req.url.startsWith("/api/")) {
        return res.status(404).json({ error: "API route not found" });
      }
      const indexPath = import_path.default.join(distPath, "index.html");
      if (import_fs.default.existsSync(indexPath)) {
        let template = import_fs.default.readFileSync(indexPath, "utf-8");
        template = await injectMetaTags(template, req.originalUrl);
        res.send(template);
      } else {
        res.status(404).send("Application shell (index.html) not found. Please compile the app.");
      }
    });
  }
  if (!process.env.VERCEL) {
    const server = app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://0.0.0.0:${PORT}`);
    });
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        console.error(`Port ${PORT} is already in use. Another instance may be running.`);
      } else {
        console.error("Server error:", err);
      }
    });
    process.on("uncaughtException", (err) => {
      console.error("[Background Daemon] Uncaught exception safely handled:", err);
    });
    process.on("unhandledRejection", (reason) => {
      console.error("[Background Daemon] Unhandled rejection safely handled:", reason);
    });
    setInterval(() => {
    }, 6e4);
  }
}
if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error("[Server] Fatal startup error:", err);
  });
}
var server_default = app;
//# sourceMappingURL=server.cjs.map
