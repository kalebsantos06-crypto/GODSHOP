import { format } from 'date-fns';
import { AnnualCashClosingRecord, AnnualClosingsState } from '../types';
import {
  calculateReceivablesSummary,
  fromCents,
  getCalculatedInstallments,
  isSaleClientDeleted,
  parseLocalDate,
  toCents,
} from '../lib/dateUtils';
import { safeSaveStoreSetting } from '../utils/imageStorageUtils';
import { hasSaleSignature } from '../lib/promissoryNote';

export const ANNUAL_CLOSINGS_STORAGE_KEY = 'godshop_annual_closings';

function generateClosingId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `closing_${crypto.randomUUID()}`;
  }
  return `closing_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function normalizeAnnualClosingsState(raw: unknown): AnnualClosingsState {
  if (!raw) return { records: [], updatedAt: '' };
  let parsed: any = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { records: [], updatedAt: '' };
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { records: [], updatedAt: '' };
  }
  const records = Array.isArray(parsed.records)
    ? parsed.records.filter((r: any) => r && typeof r === 'object' && r.id)
    : [];
  records.sort((a: AnnualCashClosingRecord, b: AnnualCashClosingRecord) => {
    const tA = new Date(a.closedAt || a.updatedAt || 0).getTime();
    const tB = new Date(b.closedAt || b.updatedAt || 0).getTime();
    return tB - tA;
  });
  return {
    records,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
  };
}

export function loadAnnualClosingsState(): AnnualClosingsState {
  if (typeof window === 'undefined') return { records: [], updatedAt: '' };
  try {
    const raw = localStorage.getItem(ANNUAL_CLOSINGS_STORAGE_KEY);
    return normalizeAnnualClosingsState(raw);
  } catch {
    return { records: [], updatedAt: '' };
  }
}

export function mergeAnnualClosingsStates(localRaw: unknown, cloudRaw: unknown): AnnualClosingsState {
  const localState = normalizeAnnualClosingsState(localRaw);
  const cloudState = normalizeAnnualClosingsState(cloudRaw);
  const byId = new Map<string, AnnualCashClosingRecord>();

  for (const rec of [...localState.records, ...cloudState.records]) {
    const prev = byId.get(rec.id);
    if (!prev) {
      byId.set(rec.id, rec);
      continue;
    }
    const prevTime = new Date(prev.updatedAt || prev.reopenedAt || prev.closedAt || 0).getTime();
    const curTime = new Date(rec.updatedAt || rec.reopenedAt || rec.closedAt || 0).getTime();
    if (curTime >= prevTime) {
      byId.set(rec.id, rec);
    }
  }

  const mergedRecords = Array.from(byId.values()).sort((a, b) => {
    const tA = new Date(a.closedAt || a.updatedAt || 0).getTime();
    const tB = new Date(b.closedAt || b.updatedAt || 0).getTime();
    return tB - tA;
  });

  const localUpd = new Date(localState.updatedAt || 0).getTime();
  const cloudUpd = new Date(cloudState.updatedAt || 0).getTime();
  const maxRecUpd = mergedRecords.reduce(
    (max, r) => Math.max(max, new Date(r.updatedAt || r.closedAt || 0).getTime()),
    0
  );
  const bestMs = Math.max(localUpd, cloudUpd, maxRecUpd);

  return {
    records: mergedRecords,
    updatedAt: bestMs > 0 ? new Date(bestMs).toISOString() : '',
  };
}

export async function saveAnnualClosingsState(state: AnnualClosingsState): Promise<void> {
  const serialized = JSON.stringify({
    records: state.records,
    updatedAt: state.updatedAt || new Date().toISOString(),
  });
  await safeSaveStoreSetting(ANNUAL_CLOSINGS_STORAGE_KEY, serialized);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('annual_closings_updated', { detail: state })
    );
  }
}

export function getActiveClosings(state: AnnualClosingsState): AnnualCashClosingRecord[] {
  return state.records.filter((r) => !r.reopened);
}

export function getLatestActiveClosing(state: AnnualClosingsState): AnnualCashClosingRecord | null {
  const active = getActiveClosings(state);
  return active.length > 0 ? active[0] : null;
}

export function getClosedSaleIdsSet(state: AnnualClosingsState): Set<string> {
  const closedIds = new Set<string>();
  for (const rec of getActiveClosings(state)) {
    if (Array.isArray(rec.saleIdsSnapshot)) {
      for (const id of rec.saleIdsSnapshot) {
        if (id) closedIds.add(String(id));
      }
    }
  }
  return closedIds;
}

/**
 * Returns sales that belong to the current open cycle (i.e. NOT included in any active annual closing).
 * Note: Pending installments from closed sales remain visible via all-time receivable calculations.
 */
export function filterSalesForActiveCycle(sales: any[], state: AnnualClosingsState): any[] {
  if (!Array.isArray(sales) || sales.length === 0) return [];
  const activeClosings = getActiveClosings(state);
  if (activeClosings.length === 0) return sales;

  const closedIds = getClosedSaleIdsSet(state);
  const latestClosedMs = Math.max(
    ...activeClosings.map((r) => new Date(r.closedAt || r.periodEnd || 0).getTime()).filter(Number.isFinite)
  );

  return sales.filter((sale) => {
    if (!sale || !sale.id) return false;
    if (closedIds.has(String(sale.id))) return false;

    // Fallback guard if a sale came from an older snapshot without being in saleIdsSnapshot
    const createdAtMs = sale.created_at ? new Date(sale.created_at).getTime() : 0;
    if (Number.isFinite(latestClosedMs) && latestClosedMs > 0 && createdAtMs > 0) {
      return createdAtMs > latestClosedMs;
    }

    return true;
  });
}

export interface AnnualClosingPreview {
  cycleSales: any[];
  periodStart: string;
  periodEnd: string;
  salesCount: number;
  grossRevenue: number;
  totalReceived: number;
  totalProfit: number;
  receivedProfit: number;
  carriedOverPendingGross: number;
  carriedOverPendingProfit: number;
  carriedOverPendingCount: number;
  signedSalesCount: number;
  pendingSignatureCount: number;
  stockCountAtClose: number;
  stockCostAtClose: number;
}

export function buildAnnualClosingPreview(params: {
  allSales: any[];
  clients: any[];
  snapshots?: any[];
  getSaleProfit: (sale: any) => number;
  state: AnnualClosingsState;
  stockCount: number;
  stockCost: number;
}): AnnualClosingPreview {
  const { allSales, clients, snapshots, getSaleProfit, state, stockCount, stockCost } = params;
  const cycleSales = filterSalesForActiveCycle(allSales, state);
  const cycleSummary = calculateReceivablesSummary(cycleSales, getSaleProfit, snapshots);
  const allSummary = calculateReceivablesSummary(allSales, getSaleProfit, snapshots);

  let pendingInstallmentsCount = 0;
  for (const sale of allSales || []) {
    if (!sale || !sale.installments || Number(sale.installments) <= 1) continue;
    if (isSaleClientDeleted(sale, clients)) continue;
    const calc = getCalculatedInstallments(sale, undefined, snapshots);
    for (const inst of calc) {
      if (inst.status === 'pending' && toCents(inst.expectedAmount) > 0) {
        pendingInstallmentsCount += 1;
      }
    }
  }

  let earliestSaleDate = '';
  for (const s of cycleSales) {
    if (!s?.sale_date) continue;
    const isoDay = String(s.sale_date).slice(0, 10);
    if (!earliestSaleDate || isoDay < earliestSaleDate) {
      earliestSaleDate = isoDay;
    }
  }

  const latestClosing = getLatestActiveClosing(state);
  const periodStart = earliestSaleDate || latestClosing?.periodEnd || format(new Date(), 'yyyy-01-01');
  const periodEnd = format(new Date(), 'yyyy-MM-dd');

  const signedSalesCount = cycleSales.filter((s) => hasSaleSignature(s)).length;
  const pendingSignatureCount = cycleSales.length - signedSalesCount;

  return {
    cycleSales,
    periodStart,
    periodEnd,
    salesCount: cycleSales.length,
    grossRevenue: cycleSummary.totalRevenue,
    totalReceived: cycleSummary.totalReceived,
    totalProfit: cycleSummary.totalProfit,
    receivedProfit: cycleSummary.totalReceivedProfit,
    carriedOverPendingGross: allSummary.totalRemainingBalance,
    carriedOverPendingProfit: allSummary.totalPendingProfit,
    carriedOverPendingCount: pendingInstallmentsCount,
    signedSalesCount,
    pendingSignatureCount,
    stockCountAtClose: stockCount,
    stockCostAtClose: fromCents(toCents(stockCost)),
  };
}

export function createAnnualClosingRecord(params: {
  year: number;
  label?: string;
  notes?: string;
  closedBy: string;
  preview: AnnualClosingPreview;
}): AnnualCashClosingRecord {
  const nowIso = new Date().toISOString();
  const { year, label, notes, closedBy, preview } = params;
  return {
    id: generateClosingId(),
    year,
    label: (label || `Fechamento Anual ${year}`).trim(),
    periodStart: preview.periodStart,
    periodEnd: preview.periodEnd,
    closedAt: nowIso,
    closedBy: closedBy || 'Administrador',
    notes: (notes || '').trim(),
    salesCount: preview.salesCount,
    grossRevenue: preview.grossRevenue,
    totalReceived: preview.totalReceived,
    totalProfit: preview.totalProfit,
    receivedProfit: preview.receivedProfit,
    carriedOverPendingGross: preview.carriedOverPendingGross,
    carriedOverPendingProfit: preview.carriedOverPendingProfit,
    carriedOverPendingCount: preview.carriedOverPendingCount,
    signedSalesCount: preview.signedSalesCount,
    pendingSignatureCount: preview.pendingSignatureCount,
    stockCountAtClose: preview.stockCountAtClose,
    stockCostAtClose: preview.stockCostAtClose,
    saleIdsSnapshot: preview.cycleSales.map((s) => String(s.id)).filter(Boolean),
    reopened: false,
    updatedAt: nowIso,
  };
}

export function buildClosingCsvContent(record: AnnualCashClosingRecord): string {
  const fmtNum = (n: number) => Number(n || 0).toFixed(2).replace('.', ',');
  const rows: Array<[string, string]> = [
    ['Relatório', record.label],
    ['Ano de Referência', String(record.year)],
    ['Período Inicial', record.periodStart || '-'],
    ['Período Final', record.periodEnd || '-'],
    ['Data do Fechamento', record.closedAt],
    ['Fechado por', record.closedBy],
    ['Status', record.reopened ? 'Reaberto' : 'Fechado'],
    ['Vendas no Ciclo', String(record.salesCount)],
    ['Faturamento Bruto (R$)', fmtNum(record.grossRevenue)],
    ['Total Recebido (R$)', fmtNum(record.totalReceived)],
    ['Lucro Total (R$)', fmtNum(record.totalProfit)],
    ['Lucro já Recebido (R$)', fmtNum(record.receivedProfit)],
    ['Parcelas a Receber Bruto Transportado (R$)', fmtNum(record.carriedOverPendingGross)],
    ['Lucro a Receber Transportado (R$)', fmtNum(record.carriedOverPendingProfit)],
    ['Qtd. Parcelas Pendentes Transportadas', String(record.carriedOverPendingCount)],
    ['Notas Assinadas no Ciclo', String(record.signedSalesCount)],
    ['Assinaturas Pendentes no Ciclo', String(record.pendingSignatureCount)],
    ['Itens em Estoque no Fechamento', String(record.stockCountAtClose)],
    ['Custo de Estoque no Fechamento (R$)', fmtNum(record.stockCostAtClose)],
    ['Observações', record.notes || '-'],
  ];

  const escapeCsv = (val: string) => `"${String(val).replace(/"/g, '""')}"`;
  return '\uFEFF' + ['Campo;Valor', ...rows.map(([k, v]) => `${escapeCsv(k)};${escapeCsv(v)}`)].join('\n');
}

export function downloadClosingCsv(record: AnnualCashClosingRecord): void {
  const csv = buildClosingCsvContent(record);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeName = record.label.replace(/[^a-zA-Z0-9_-]/g, '_');
  link.href = url;
  link.download = `GODSHOP_${safeName}_${format(parseLocalDate(record.periodEnd), 'yyyy-MM-dd')}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
