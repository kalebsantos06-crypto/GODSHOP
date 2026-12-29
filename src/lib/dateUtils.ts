import { addDays, addMonths, startOfDay, differenceInDays, format } from 'date-fns';
import { getCachedLocalJson } from '../services/smartCache';

/**
 * Parses a date string (either YYYY-MM-DD or full ISO format) 
 * as a local date object, preventing timezone-induced day shifts.
 */
export function parseLocalDate(dateStr: string | null | undefined): Date {
  if (!dateStr || typeof dateStr !== 'string' || dateStr === '[truncated]') {
    return new Date();
  }
  
  // Extract YYYY-MM-DD from the string
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1; // 0-indexed
    const day = parseInt(match[3], 10);
    // Set to 12:00:00 local time to avoid any daylight savings or timezone shift
    const constructed = new Date(year, month, day, 12, 0, 0);
    if (!isNaN(constructed.getTime())) {
      return constructed;
    }
  }
  
  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) {
    return new Date();
  }
  return parsed;
}

export function safeFormatDate(date: any, formatStr: string, options?: any): string {
  try {
    const d = typeof date === 'string' ? parseLocalDate(date) : (date instanceof Date ? date : new Date(date));
    if (!d || isNaN(d.getTime())) {
      return format(new Date(), formatStr, options);
    }
    return format(d, formatStr, options);
  } catch (e) {
    return '--/--';
  }
}

export interface CalculatedInstallment {
  index: number;
  expectedAmount: number;
  paidAmount: number;
  dueDate: Date;
  status: 'fully_paid' | 'pending';
}

export interface NotificationItem {
  id: string;
  clientName: string;
  clientPhone: string;
  itemName: string;
  installmentIndex: number;
  expectedAmount: number;
  dueDate: Date;
  status: 'fully_paid' | 'pending';
  daysDiff: number;
  saleId: string;
  saleData: any;
  clientData?: any;
  iphoneData?: any;
  consoleData?: any;
}

export function toCents(amount: number | string | null | undefined): number {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Number((cents / 100).toFixed(2));
}

/**
 * Deterministic balanced cent distribution across `count` installments.
 * Guarantees exact cent sum (0.00 drift) with remainder cents (+1) distributed
 * evenly to the final `remainder` installments (e.g. R$ 1.610,00 / 15 =>
 * 10x R$ 107,33 + 5x R$ 107,34 = R$ 1.610,00).
 */
export function distributeCents(totalCents: number, count: number): number[] {
  const safeCount = Math.max(1, Math.round(Number(count) || 1));
  const safeTotalCents = Math.max(0, Math.round(Number(totalCents) || 0));
  const baseCents = Math.floor(safeTotalCents / safeCount);
  const remainder = safeTotalCents % safeCount;

  const result: number[] = [];
  for (let i = 0; i < safeCount; i++) {
    const extra = i >= safeCount - remainder ? 1 : 0;
    result.push(baseCents + extra);
  }
  return result;
}

export interface InstallmentGroupSummary {
  count: number;
  cents: number;
  amount: number;
}

export function getInstallmentScheduleSummary(totalAmount: number, count: number): {
  totalCents: number;
  totalAmount: number;
  baseAmount: number;
  groups: InstallmentGroupSummary[];
  label: string;
} {
  const safeCount = Math.max(1, Math.round(Number(count) || 1));
  const totalCents = Math.max(0, toCents(totalAmount));
  const dist = distributeCents(totalCents, safeCount);

  const groups: InstallmentGroupSummary[] = [];
  for (const cents of dist) {
    const prev = groups[groups.length - 1];
    if (prev && prev.cents === cents) {
      prev.count += 1;
    } else {
      groups.push({ count: 1, cents, amount: fromCents(cents) });
    }
  }

  const fmt = (val: number) =>
    val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  return {
    totalCents,
    totalAmount: fromCents(totalCents),
    baseAmount: groups[0]?.amount ?? 0,
    groups,
    label: groups.map((g) => `${g.count}x de ${fmt(g.amount)}`).join(' + '),
  };
}

/**
 * Computes default 1st installment due date for a new sale (+7d Semanal, +15d Quinzenal, +1 month Mensal).
 */
export function getDefaultFirstInstallmentDate(
  saleDateStr?: string | null,
  frequency?: string | null
): string {
  const baseDate = parseLocalDate(saleDateStr || format(new Date(), 'yyyy-MM-dd'));
  const freq = (frequency || 'Mensal').toString().trim().toLowerCase();

  let firstDue: Date;
  if (freq.startsWith('seman')) {
    firstDue = addDays(baseDate, 7);
  } else if (freq.startsWith('quinzen')) {
    firstDue = addDays(baseDate, 15);
  } else {
    firstDue = addMonths(baseDate, 1);
  }

  return format(firstDue, 'yyyy-MM-dd');
}

/**
 * Calculates exact due date for an installment index based on sale frequency and dates.
 * Always computes directly from baseDate to avoid cumulative calendar drift on 28/29/30/31-day months.
 */
export function getInstallmentDate(sale: any, index: number): Date {
  if (!sale) return new Date();

  const safeIndex = Math.max(1, Math.round(Number(index) || 1));
  const hasFirstDate = Boolean(
    sale.first_installment_date && String(sale.first_installment_date).trim() !== ''
  );
  const baseDateStr = hasFirstDate ? sale.first_installment_date : sale.sale_date;
  const baseDate = parseLocalDate(baseDateStr);

  const multiplier = hasFirstDate ? safeIndex - 1 : safeIndex;
  const freq = (sale.installment_frequency || 'Mensal').toString().trim().toLowerCase();

  if (freq.startsWith('seman')) {
    return addDays(baseDate, multiplier * 7);
  } else if (freq.startsWith('quinzen')) {
    return addDays(baseDate, multiplier * 15);
  } else {
    return addMonths(baseDate, multiplier);
  }
}

function extractCustomPaymentAmount(val: any): number {
  if (val && typeof val === 'object') {
    if (val.paid === false) return 0;
    return Number(val.amount) || 0;
  }
  return Number(val) || 0;
}

function parsePaymentsMap(raw: any): { [key: number]: number } {
  const out: { [key: number]: number } = {};
  if (!raw) return out;
  let obj: any = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return out;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return out;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const idx = Number(k);
    if (!Number.isFinite(idx) || idx < 1) continue;
    const amtCents = Math.max(0, toCents(extractCustomPaymentAmount(v)));
    out[idx] = fromCents(amtCents);
  }
  return out;
}

function getEffectiveSnapshotsList(snapshotsList?: any[]): any[] {
  if (Array.isArray(snapshotsList)) return snapshotsList;
  if (typeof window === 'undefined') return [];
  return getCachedLocalJson<any[]>('db_fallback_collection_snapshots', []);
}

/**
 * Generates the precise installment schedule, paid amounts, and pending amounts for a sale
 * operating exclusively with integer cents to avoid floating-point discrepancies.
 */
export function getCalculatedInstallments(
  sale: any,
  customPayments?: { [key: number]: number } | string,
  snapshotsList?: any[]
): CalculatedInstallment[] {
  if (!sale) return [];

  const sellPriceCents = toCents(sale.sell_price || 0);
  const downPaymentCents = toCents(sale.down_payment || 0);
  const totalCents = Math.max(0, sellPriceCents - downPaymentCents);
  const baseInstCount = Math.max(1, Math.round(Number(sale.installments) || 1));
  const baseDistributionCents = distributeCents(totalCents, baseInstCount);

  let paymentsMap: { [key: number]: number } = {};

  if (customPayments !== undefined) {
    paymentsMap = parsePaymentsMap(customPayments);
  } else {
    // 1. Read sale.custom_payments on record
    const recordMap = parsePaymentsMap(sale.custom_payments);
    const hasRecordKeys = Object.keys(recordMap).length > 0;
    const recordPaidCount = Object.values(recordMap).filter((v) => toCents(v) > 0).length;

    // 2. Read cached localStorage inst_payments_${sale.id} if available
    const cachedRaw =
      typeof window !== 'undefined' && sale.id
        ? getCachedLocalJson<any>(`inst_payments_${sale.id}`, null)
        : null;
    const cachedMap = parsePaymentsMap(cachedRaw);
    const hasCachedKeys = Object.keys(cachedMap).length > 0;
    const cachedPaidCount = Object.values(cachedMap).filter((v) => toCents(v) > 0).length;

    const declaredPaidCount = Math.max(0, Math.round(Number(sale.installments_paid) || 0));

    if (hasRecordKeys && (recordPaidCount > 0 || !hasCachedKeys || (cachedPaidCount === 0 && declaredPaidCount === 0))) {
      paymentsMap = { ...recordMap };
    } else if (hasCachedKeys && (cachedPaidCount > 0 || !hasRecordKeys)) {
      paymentsMap = { ...cachedMap };
    } else if (hasRecordKeys) {
      paymentsMap = { ...recordMap };
    }

    // 3. Reconcile confirmed payment snapshots (collection_snapshots with frozen_reason === 'payment_confirmed')
    if (sale.id) {
      const effectiveSnapshots = getEffectiveSnapshotsList(snapshotsList);
      for (const snap of effectiveSnapshots) {
        if (!snap || snap.sale_id !== sale.id) continue;
        if (snap.frozen && snap.frozen_reason === 'payment_confirmed') {
          const snapIdx = Math.round(Number(snap.installment_index) || 0);
          if (snapIdx >= 1 && toCents(paymentsMap[snapIdx] || 0) <= 0) {
            const fallbackCents =
              baseDistributionCents[snapIdx - 1] ??
              baseDistributionCents[baseDistributionCents.length - 1] ??
              0;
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

    // 4. Backfill sequential slots if sale.installments_paid exceeds recorded positive payments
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

  const list: CalculatedInstallment[] = [];
  let totalPaidCents = 0;
  const paidIndices: number[] = [];
  const unpaidIndices: number[] = [];
  const paidCentsMap: { [key: number]: number } = {};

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

  // Include any extra indices added beyond baseInstCount in customPayments / paymentsMap
  const extraKeys = Object.keys(paymentsMap)
    .map(Number)
    .filter((k) => !isNaN(k) && k > baseInstCount)
    .sort((a, b) => a - b);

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

  const allIndices = Array.from(new Set([...paidIndices, ...unpaidIndices])).sort((a, b) => a - b);

  if (unpaidIndices.length > 0) {
    const expectedCentsMap: { [key: number]: number } = {};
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
        status: isPaid ? 'fully_paid' : 'pending'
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
        status: 'fully_paid'
      });
    }
  }

  return list;
}

const clientsIndexCache = new WeakMap<
  any[],
  {
    byId: Map<string, any>;
    byName: Map<string, any>;
    byCpf: Map<string, any>;
    byPhone: Map<string, any>;
  }
>();

function getClientsIndex(clientsList: any[]) {
  let cached = clientsIndexCache.get(clientsList);
  if (cached) return cached;
  const byId = new Map<string, any>();
  const byName = new Map<string, any>();
  const byCpf = new Map<string, any>();
  const byPhone = new Map<string, any>();
  for (const c of clientsList) {
    if (!c) continue;
    if (c.id && !byId.has(c.id)) byId.set(c.id, c);
    if (c.name) {
      const normName = String(c.name).trim().toLowerCase();
      if (normName && !byName.has(normName)) byName.set(normName, c);
    }
    if (c.cpf) {
      const normCpf = String(c.cpf).replace(/\D/g, '');
      if (normCpf && !byCpf.has(normCpf)) byCpf.set(normCpf, c);
    }
    if (c.phone) {
      const normPhone = String(c.phone).replace(/\D/g, '');
      if (normPhone && !byPhone.has(normPhone)) byPhone.set(normPhone, c);
    }
  }
  cached = { byId, byName, byCpf, byPhone };
  clientsIndexCache.set(clientsList, cached);
  return cached;
}

/**
 * Robustly resolves client information for a sale across ID, embedded objects, name, or flat fields.
 */
export function getSaleClient(sale: any, clientsList: any[] = []) {
  if (!sale) return null;

  const hasClients = Array.isArray(clientsList) && clientsList.length > 0;
  const idx = hasClients ? getClientsIndex(clientsList) : null;

  // 1. Match by client_id in clients list
  if (sale.client_id && idx) {
    const foundById = idx.byId.get(sale.client_id);
    if (foundById) return foundById;
  }

  // 2. Embedded client object on sale
  if (sale.client && typeof sale.client === 'object' && (sale.client.name || sale.client.phone)) {
    return {
      id: sale.client_id || sale.client.id || 'embedded',
      name: sale.client.name || sale.client_name || 'Cliente',
      phone: sale.client.phone || sale.client_phone || sale.phone || '',
      cpf: sale.client.cpf || sale.client_cpf || sale.cpf || '',
      email: sale.client.email || sale.client_email || '',
      address: sale.client.address || sale.client_address || '',
      city: sale.client.city || sale.client_city || '',
      state: sale.client.state || sale.client_state || ''
    };
  }

  // 3. Match by name in clients list
  const saleName = sale.client_name || sale.client?.name;
  if (saleName && idx) {
    const foundByName = idx.byName.get(String(saleName).trim().toLowerCase());
    if (foundByName) return foundByName;
  }

  // 4. Match by CPF or Phone in clients list
  const saleCpf = sale.client_cpf || sale.client?.cpf;
  const salePhone = sale.client_phone || sale.client?.phone || sale.phone;
  if (idx) {
    if (saleCpf) {
      const foundByCpf = idx.byCpf.get(String(saleCpf).replace(/\D/g, ''));
      if (foundByCpf) return foundByCpf;
    }
    if (salePhone) {
      const foundByPhone = idx.byPhone.get(String(salePhone).replace(/\D/g, ''));
      if (foundByPhone) return foundByPhone;
    }
  }

  // 5. Flat fields on sale record
  if (sale.client_name || sale.client_phone || sale.client_cpf) {
    return {
      id: sale.client_id || 'flat',
      name: sale.client_name || 'Cliente Sem Nome',
      phone: sale.client_phone || sale.phone || '',
      cpf: sale.client_cpf || sale.cpf || '',
      email: sale.client_email || sale.email || '',
      address: sale.client_address || sale.address || '',
      city: sale.client_city || sale.city || '',
      state: sale.client_state || sale.state || ''
    };
  }

  return null;
}

export interface ClientLookupIndexes {
  byId: Map<string, any>;
  byName: Map<string, any>;
  byCpf: Map<string, any>;
  byPhone: Map<string, any>;
}

export function buildClientLookupIndexes(clientsList: any[] = []): ClientLookupIndexes {
  const byId = new Map<string, any>();
  const byName = new Map<string, any>();
  const byCpf = new Map<string, any>();
  const byPhone = new Map<string, any>();

  for (const c of clientsList || []) {
    if (!c) continue;
    if (c.id && !byId.has(c.id)) byId.set(c.id, c);
    if (c.name) {
      const normName = String(c.name).trim().toLowerCase();
      if (normName && !byName.has(normName)) byName.set(normName, c);
    }
    if (c.cpf) {
      const normCpf = String(c.cpf).replace(/\D/g, '');
      if (normCpf && !byCpf.has(normCpf)) byCpf.set(normCpf, c);
    }
    if (c.phone) {
      const normPhone = String(c.phone).replace(/\D/g, '');
      if (normPhone && !byPhone.has(normPhone)) byPhone.set(normPhone, c);
    }
  }

  return { byId, byName, byCpf, byPhone };
}

/**
 * Checks whether a sale's client was deleted (either recorded in local/synced
 * deleted client IDs or absent from the loaded active clients list).
 * Keeps historical sale rows intact while hiding them from notifications & collections.
 */
export function isSaleClientDeleted(
  sale: any,
  clientsList: any[] = [],
  precomputedIndexes?: ClientLookupIndexes
): boolean {
  if (!sale) return false;

  const deletedIds = getCachedLocalJson<string[]>('db_deleted_clients', []);
  const deletedSet = deletedIds.length > 0 ? new Set(deletedIds) : null;
  const saleClientId = String(sale.client_id || sale.client?.id || '').trim();

  if (saleClientId && deletedSet?.has(saleClientId)) {
    return true;
  }

  const indexes = precomputedIndexes || buildClientLookupIndexes(clientsList);
  const hasActiveClients = Array.isArray(clientsList) && clientsList.length > 0;

  if (saleClientId && hasActiveClients) {
    if (indexes.byId.has(saleClientId)) return false;

    const saleCpf = String(sale.client_cpf || sale.client?.cpf || sale.cpf || '').replace(/\D/g, '');
    if (saleCpf && indexes.byCpf.has(saleCpf)) return false;

    const salePhone = String(sale.client_phone || sale.client?.phone || sale.phone || '').replace(/\D/g, '');
    if (salePhone && indexes.byPhone.has(salePhone)) return false;

    return true;
  }

  if (!saleClientId) {
    const deletedMeta = getCachedLocalJson<Array<{ id?: string; name?: string; cpf?: string; phone?: string }>>(
      'db_deleted_clients_meta',
      []
    );
    if (deletedMeta.length > 0) {
      const saleCpf = String(sale.client_cpf || sale.client?.cpf || sale.cpf || '').replace(/\D/g, '');
      const salePhone = String(sale.client_phone || sale.client?.phone || sale.phone || '').replace(/\D/g, '');
      const saleName = String(sale.client_name || sale.client?.name || '').trim().toLowerCase();

      const matchedActive =
        (saleCpf && indexes.byCpf.has(saleCpf)) ||
        (salePhone && indexes.byPhone.has(salePhone)) ||
        (saleName && indexes.byName.has(saleName));

      if (!matchedActive) {
        const matchedDeleted = deletedMeta.some((d) => {
          const dCpf = String(d?.cpf || '').replace(/\D/g, '');
          const dPhone = String(d?.phone || '').replace(/\D/g, '');
          const dName = String(d?.name || '').trim().toLowerCase();
          return (
            (saleCpf && dCpf && saleCpf === dCpf) ||
            (salePhone && dPhone && salePhone === dPhone) ||
            (saleName && dName && saleName === dName)
          );
        });
        if (matchedDeleted) return true;
      }
    }
  }

  return false;
}

/**
 * Compiles real-time installment notifications across all sales using O(1) Map joins.
 */
export function getSaleNotifications(
  salesList: any[],
  clientsList: any[] = [],
  iphonesList: any[] = [],
  consolesList: any[] = [],
  snapshotsList?: any[]
): NotificationItem[] {
  const notifications: NotificationItem[] = [];
  if (!salesList || salesList.length === 0) return notifications;

  const today = startOfDay(new Date());

  // Pre-build O(1) lookup indexes once instead of O(N*M) linear scans per sale
  const clientIndexes = buildClientLookupIndexes(clientsList);
  const { byId: clientsById, byName: clientsByName, byCpf: clientsByCpf, byPhone: clientsByPhone } = clientIndexes;

  const iphonesById = new Map<string, any>();
  for (const ip of iphonesList || []) {
    if (ip?.id) iphonesById.set(ip.id, ip);
  }
  const consolesById = new Map<string, any>();
  for (const con of consolesList || []) {
    if (con?.id) consolesById.set(con.id, con);
  }

  const resolveIndexedSaleClient = (sale: any) => {
    if (!sale) return null;
    if (sale.client_id) {
      const found = clientsById.get(sale.client_id);
      if (found) return found;
    }
    if (sale.client && typeof sale.client === 'object' && (sale.client.name || sale.client.phone)) {
      return {
        id: sale.client_id || sale.client.id || 'embedded',
        name: sale.client.name || sale.client_name || 'Cliente',
        phone: sale.client.phone || sale.client_phone || sale.phone || '',
        cpf: sale.client.cpf || sale.client_cpf || sale.cpf || '',
        email: sale.client.email || sale.client_email || '',
        address: sale.client.address || sale.client_address || '',
        city: sale.client.city || sale.client_city || '',
        state: sale.client.state || sale.client_state || ''
      };
    }
    const saleName = sale.client_name || sale.client?.name;
    if (saleName) {
      const found = clientsByName.get(String(saleName).trim().toLowerCase());
      if (found) return found;
    }
    const saleCpf = sale.client_cpf || sale.client?.cpf;
    if (saleCpf) {
      const found = clientsByCpf.get(String(saleCpf).replace(/\D/g, ''));
      if (found) return found;
    }
    const salePhone = sale.client_phone || sale.client?.phone || sale.phone;
    if (salePhone) {
      const found = clientsByPhone.get(String(salePhone).replace(/\D/g, ''));
      if (found) return found;
    }
    if (sale.client_name || sale.client_phone || sale.client_cpf) {
      return {
        id: sale.client_id || 'flat',
        name: sale.client_name || 'Cliente Sem Nome',
        phone: sale.client_phone || sale.phone || '',
        cpf: sale.client_cpf || sale.cpf || '',
        email: sale.client_email || sale.email || '',
        address: sale.client_address || sale.address || '',
        city: sale.client_city || sale.city || '',
        state: sale.client_state || sale.state || ''
      };
    }
    return null;
  };

  for (const sale of salesList) {
    if (!sale || !sale.installments || Number(sale.installments) <= 1) continue;
    if (isSaleClientDeleted(sale, clientsList, clientIndexes)) continue;

    const calculatedList = getCalculatedInstallments(sale, undefined, snapshotsList);
    const totalPendingCents = calculatedList
      .filter((inst) => inst.status === 'pending')
      .reduce((acc, inst) => acc + Math.max(0, toCents(inst.expectedAmount)), 0);
    if (totalPendingCents <= 0) continue;

    const client = resolveIndexedSaleClient(sale);
    const iphone = sale.iphone_id ? iphonesById.get(sale.iphone_id) : undefined;
    const consoleObj = sale.console_id ? consolesById.get(sale.console_id) : undefined;

    const categoryName = consoleObj ? (consoleObj.category === 'tv' ? 'TV' : (consoleObj.category === 'rice_cooker' ? 'Panela Elétrica' : (consoleObj.category === 'outro' ? 'Eletro' : 'Console'))) : 'Aparelho';
    const itemName = iphone ? `${iphone.model} ${iphone.storage}` : (consoleObj ? `${categoryName} ${consoleObj.model}` : 'Aparelho');

    for (const inst of calculatedList) {
      if (inst.status === 'pending' && toCents(inst.expectedAmount) > 0) {
        const dueDay = startOfDay(inst.dueDate);
        const daysDiff = differenceInDays(dueDay, today);

        notifications.push({
          id: `${sale.id}_inst_${inst.index}`,
          clientName: client?.name || 'Cliente Sem Nome',
          clientPhone: client?.phone ? client.phone.replace(/\D/g, '') : '',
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

/**
 * Returns total received gross amount in integer cents for a single sale,
 * respecting down_payment, custom_payments, localStorage fallback, snapshots, and installments_paid.
 */
export function getSaleReceivedCents(sale: any, snapshotsList?: any[]): number {
  if (!sale) return 0;
  const sellPriceCents = Math.max(0, toCents(Number(sale.sell_price) || 0));
  const downPaymentCents = Math.max(0, toCents(Number(sale.down_payment) || 0));
  const totalInstallments = Math.max(1, Math.round(Number(sale.installments) || 1));

  if (totalInstallments > 1) {
    const calculatedList = getCalculatedInstallments(sale, undefined, snapshotsList);
    const paidInstallmentsCents = calculatedList.reduce(
      (acc, inst) => acc + Math.max(0, toCents(inst.paidAmount)),
      0
    );
    return downPaymentCents + paidInstallmentsCents;
  }

  return sellPriceCents;
}

export interface ReceivablesSummary {
  totalRevenue: number;
  totalReceived: number;
  totalRemainingBalance: number;
  totalProfit: number;
  totalReceivedProfit: number;
  totalPendingProfit: number;
}

/**
 * Computes gross revenue/receivable AND profit-only receivable/realized totals
 * across all sales in integer cents (zero floating-point drift).
 */
export function calculateReceivablesSummary(
  sales: any[],
  getSaleProfit: (sale: any) => number,
  snapshotsList?: any[]
): ReceivablesSummary {
  let revenueCents = 0;
  let receivedCents = 0;
  let remainingBalanceCents = 0;
  let profitCents = 0;
  let pendingProfitCents = 0;

  for (const sale of sales || []) {
    if (!sale) continue;
    const sellPriceCents = Math.max(0, toCents(Number(sale.sell_price) || 0));
    const saleProfitCents = toCents(Number(getSaleProfit(sale)) || 0);
    const saleReceivedCents = getSaleReceivedCents(sale, snapshotsList);
    const remainingGrossCents = Math.max(0, sellPriceCents - saleReceivedCents);
    const isInstallmentSale = Math.round(Number(sale.installments) || 1) > 1;

    revenueCents += sellPriceCents;
    receivedCents += saleReceivedCents;
    remainingBalanceCents += remainingGrossCents;
    profitCents += saleProfitCents;

    if (isInstallmentSale && sellPriceCents > 0 && remainingGrossCents > 0) {
      const clampedRemaining = Math.min(sellPriceCents, remainingGrossCents);
      pendingProfitCents += Math.round((saleProfitCents * clampedRemaining) / sellPriceCents);
    }
  }

  const receivedProfitCents = profitCents - pendingProfitCents;

  return {
    totalRevenue: fromCents(revenueCents),
    totalReceived: fromCents(receivedCents),
    totalRemainingBalance: fromCents(remainingBalanceCents),
    totalProfit: fromCents(profitCents),
    totalReceivedProfit: fromCents(receivedProfitCents),
    totalPendingProfit: fromCents(pendingProfitCents),
  };
}

