import { differenceInDays, format, startOfDay } from 'date-fns';
import {
  BillingConfig,
  BillingMessageTemplateKey,
  BillingTemplateConfig,
  Client,
  CollectionHistoryRecord,
  InstallmentBillingCalculation,
  InstallmentChargeSnapshot,
  InstallmentChargeStatus,
  Sale,
} from '../types';
import {
  buildClientLookupIndexes,
  CalculatedInstallment,
  distributeCents,
  fromCents,
  getCalculatedInstallments,
  getSaleClient,
  isSaleClientDeleted,
  toCents,
} from '../lib/dateUtils';
import { formatBRL } from '../lib/formatCurrency';
import { supabase } from '../lib/supabase';
import { db } from './db';
import { safeSetLocalStorage } from '../utils/imageStorageUtils';
import { primeCachedLocalJson } from './smartCache';
import { cancelBillingNotificationsForInstallment } from './notifications';

export const BILLING_CONFIG_STORAGE_KEY = 'godshop_billing_config';
export const BILLING_TEMPLATES_STORAGE_KEY = 'godshop_billing_templates';

export const BILLING_TEMPLATE_VARIABLES: Array<{ token: string; label: string; example: string }> = [
  { token: '{cliente}', label: 'Nome do cliente', example: 'João Silva' },
  { token: '{produto}', label: 'Produto comprado', example: 'iPhone 13 128GB' },
  { token: '{parcela}', label: 'Nº da parcela', example: '2/6' },
  { token: '{vencimento}', label: 'Data de vencimento', example: '15/11/2026' },
  { token: '{dias_atraso}', label: 'Dias de atraso', example: '5' },
  { token: '{dias_tolerancia}', label: 'Dias de tolerância', example: '1' },
  { token: '{valor_original}', label: 'Valor original', example: 'R$ 350,00' },
  { token: '{multa}', label: 'Multa', example: 'R$ 7,00' },
  { token: '{juros}', label: 'Juros acumulados', example: 'R$ 0,58' },
  { token: '{valor_atualizado}', label: 'Total atualizado', example: 'R$ 357,58' },
  { token: '{instrucoes}', label: 'Instruções de pagamento', example: 'Envie o comprovante...' },
  { token: '{pix}', label: 'Chave Pix', example: 'Chave Pix...' },
  { token: '{loja}', label: 'Nome da loja', example: 'GODSHOP' },
  { token: '{atendente}', label: 'Atendente', example: 'Karen' },
];

export const DEFAULT_PAYMENT_INSTRUCTIONS =
  'Para regularizar, realize o pagamento via Pix e nos envie o comprovante por aqui para darmos baixa imediata no seu carnê.';

export const DEFAULT_BILLING_CONFIG: BillingConfig = {
  enabled: true,
  toleranceDays: 1,
  lateFeePercent: 2,
  dailyInterestPercent: 0.033,
  interestMode: 'simple',
  baseCalculation: 'original_installment',
  preventDuplicateCharges: true,
  prolongedOverdueDays: 15,
  pixKey: '',
  paymentInstructions: DEFAULT_PAYMENT_INSTRUCTIONS,
};

export const DEFAULT_BILLING_TEMPLATES: BillingTemplateConfig[] = [
  {
    key: 'before_due',
    label: '1. Lembrete Antes do Vencimento',
    description: 'Lembrete cordial enviado antes da data de vencimento da parcela.',
    body: `Olá, {cliente}! Tudo bem? Aqui é {atendente}, da {loja}.

Passando com um lembrete amigável sobre a {parcela}ª parcela referente à sua compra ({produto}), com vencimento previsto para {vencimento} no valor de {valor_original}.

{instrucoes}

Chave Pix para pagamento:
{pix}

Caso já tenha efetuado o pagamento, por favor desconsidere esta mensagem. Agradecemos a preferência!`,
  },
  {
    key: 'due_today',
    label: '2. Aviso no Dia do Vencimento',
    description: 'Mensagem educada informando que a parcela vence na data de hoje.',
    body: `Olá, {cliente}! Aqui é {atendente}, da {loja}.

Lembramos que hoje ({vencimento}) é o vencimento da sua {parcela}ª parcela referente ao produto {produto}, no valor de {valor_original}.

{instrucoes}

Dados Pix:
{pix}

Qualquer dúvida ou se precisar de suporte, estamos à disposição por aqui!`,
  },
  {
    key: 'after_tolerance',
    label: '3. Aviso Após Período de Tolerância',
    description: 'Primeiro aviso respeitoso logo após o término dos dias de tolerância.',
    body: `Olá, {cliente}. Aqui é {atendente}, da {loja}.

Identificamos que a {parcela}ª parcela referente à sua compra ({produto}), com vencimento em {vencimento}, completou {dias_atraso} dia(s) de atraso após o prazo de tolerância ({dias_tolerancia} dia).

Resumo atualizado da parcela:
• Valor original: {valor_original}
• Multa contratual: {multa}
• Juros simples proporcionais: {juros}
• Total atualizado: {valor_atualizado}

{instrucoes}

Pix para regularização:
{pix}

Ficamos à disposição para esclarecimentos ou confirmação do pagamento.`,
  },
  {
    key: 'detailed_overdue',
    label: '4. Cobrança com Juros e Multa Detalhados',
    description: 'Cobrança profissional detalhando valor original, multa, juros simples e total atualizado.',
    body: `Olá, {cliente}. Aqui é {atendente}, da {loja}.

Entramos em contato para atualizar os dados referentes à {parcela}ª parcela em aberto da sua compra ({produto}):

• Data de vencimento: {vencimento}
• Dias em atraso: {dias_atraso} dia(s)
• Valor original da parcela: {valor_original}
• Multa de atraso: {multa}
• Juros simples acumulados: {juros}
• Total atualizado para pagamento hoje: {valor_atualizado}

{instrucoes}

Dados Pix:
{pix}

Assim que realizar o pagamento, encaminhe o comprovante para encerrarmos a incidência de encargos diários.`,
  },
  {
    key: 'prolonged_overdue',
    label: '5. Cobrança de Atraso Prolongado',
    description: 'Comunicação firme e respeitosa para atrasos prolongados, buscando negociação ou quitação.',
    body: `Olá, {cliente}. Aqui é {atendente}, do setor financeiro da {loja}.

Notamos que a {parcela}ª parcela referente à compra ({produto}), vencida em {vencimento}, permanece pendente há {dias_atraso} dia(s). Gostaríamos de auxiliar na regularização de forma prática.

Demonstrativo detalhado:
• Valor original: {valor_original}
• Multa por atraso: {multa}
• Juros simples proporcionais: {juros}
• Total atualizado: {valor_atualizado}

{instrucoes}

Chave Pix oficial:
{pix}

Caso precise alinhar uma data de pagamento ou tenha alguma pendência, responda esta mensagem para conversarmos.`,
  },
  {
    key: 'payment_confirmed',
    label: '6. Confirmação de Pagamento',
    description: 'Recibo amigável enviado ao cliente quando o pagamento da parcela é confirmado.',
    body: `Olá, {cliente}! Aqui é {atendente}, da {loja}.

Confirmamos o recebimento do pagamento da {parcela}ª parcela referente ao produto {produto} (vencimento {vencimento}).

Resumo da baixa realizada:
• Valor original da parcela: {valor_original}
• Encargos aplicados: Multa {multa} + Juros {juros}
• Total quitado: {valor_atualizado}

O cálculo de encargos desta parcela foi encerrado em nosso sistema. Muito obrigado pela confiança e pontualidade!`,
  },
];

export function resolveEffectivePixInfo(config?: Partial<BillingConfig>): string {
  const configured = config?.pixKey?.trim();
  if (configured) return configured;
  if (typeof window !== 'undefined') {
    const storedPix = localStorage.getItem('auto_pix_info')?.trim();
    if (storedPix) return storedPix;
  }
  return 'Chave Pix (Celular/Telefone): 13036942637\nNome: Kaleb dos Santos Gonçalves';
}

export function getBillingConfig(): BillingConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_BILLING_CONFIG, pixKey: resolveEffectivePixInfo(DEFAULT_BILLING_CONFIG) };
  }
  try {
    const raw = localStorage.getItem(BILLING_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_BILLING_CONFIG,
        ...parsed,
        toleranceDays: Math.max(0, Math.round(Number(parsed?.toleranceDays ?? DEFAULT_BILLING_CONFIG.toleranceDays))),
        lateFeePercent: Math.max(0, Number(parsed?.lateFeePercent ?? DEFAULT_BILLING_CONFIG.lateFeePercent)),
        dailyInterestPercent: Math.max(0, Number(parsed?.dailyInterestPercent ?? DEFAULT_BILLING_CONFIG.dailyInterestPercent)),
        prolongedOverdueDays: Math.max(2, Math.round(Number(parsed?.prolongedOverdueDays ?? DEFAULT_BILLING_CONFIG.prolongedOverdueDays))),
        interestMode: 'simple',
        baseCalculation: 'original_installment',
        preventDuplicateCharges: parsed?.preventDuplicateCharges !== false,
        pixKey: parsed?.pixKey || localStorage.getItem('auto_pix_info') || '',
        paymentInstructions: parsed?.paymentInstructions || DEFAULT_PAYMENT_INSTRUCTIONS,
      };
    }
  } catch {
    // Fallback below
  }
  return {
    ...DEFAULT_BILLING_CONFIG,
    pixKey: localStorage.getItem('auto_pix_info') || '',
  };
}

export function saveBillingConfig(next: BillingConfig): BillingConfig {
  const sanitized: BillingConfig = {
    enabled: Boolean(next.enabled),
    toleranceDays: Math.max(0, Math.round(Number(next.toleranceDays) || 0)),
    lateFeePercent: Math.max(0, Number(Number(next.lateFeePercent || 0).toFixed(4))),
    dailyInterestPercent: Math.max(0, Number(Number(next.dailyInterestPercent || 0).toFixed(4))),
    interestMode: 'simple',
    baseCalculation: 'original_installment',
    preventDuplicateCharges: next.preventDuplicateCharges !== false,
    prolongedOverdueDays: Math.max(2, Math.round(Number(next.prolongedOverdueDays) || 15)),
    pixKey: (next.pixKey || '').trim(),
    paymentInstructions: (next.paymentInstructions || DEFAULT_PAYMENT_INSTRUCTIONS).trim(),
    updated_at: new Date().toISOString(),
  };

  if (typeof window !== 'undefined') {
    safeSetLocalStorage(BILLING_CONFIG_STORAGE_KEY, JSON.stringify(sanitized));
    if (sanitized.pixKey) {
      safeSetLocalStorage('auto_pix_info', sanitized.pixKey);
    }
    window.dispatchEvent(new CustomEvent('billing_config_updated', { detail: sanitized }));
    window.dispatchEvent(new CustomEvent('device_data_mutated', { detail: { table: 'store_settings', action: 'update' } }));
  }

  return sanitized;
}

export function getBillingTemplates(): BillingTemplateConfig[] {
  if (typeof window === 'undefined') return DEFAULT_BILLING_TEMPLATES;
  try {
    const raw = localStorage.getItem(BILLING_TEMPLATES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return DEFAULT_BILLING_TEMPLATES.map((def) => {
          const found = parsed.find((item: any) => item?.key === def.key);
          return found && typeof found.body === 'string' && found.body.trim()
            ? { ...def, ...found }
            : def;
        });
      }
    }
  } catch {
    // Fallback below
  }
  return DEFAULT_BILLING_TEMPLATES;
}

export function saveBillingTemplates(templates: BillingTemplateConfig[]): BillingTemplateConfig[] {
  const now = new Date().toISOString();
  const normalized = DEFAULT_BILLING_TEMPLATES.map((def) => {
    const matched = templates.find((t) => t.key === def.key);
    return {
      ...def,
      body: matched?.body ?? def.body,
      updated_at: now,
    };
  });

  if (typeof window !== 'undefined') {
    safeSetLocalStorage(BILLING_TEMPLATES_STORAGE_KEY, JSON.stringify(normalized));
    window.dispatchEvent(new CustomEvent('billing_templates_updated', { detail: normalized }));
    window.dispatchEvent(new CustomEvent('device_data_mutated', { detail: { table: 'store_settings', action: 'update' } }));
  }

  return normalized;
}

export function resetBillingTemplate(key: BillingMessageTemplateKey): BillingTemplateConfig[] {
  const current = getBillingTemplates();
  const def = DEFAULT_BILLING_TEMPLATES.find((t) => t.key === key);
  if (!def) return current;
  return saveBillingTemplates(current.map((t) => (t.key === key ? { ...def } : t)));
}

export function resolveSaleProductName(
  sale: any,
  iphones: any[] = [],
  consoles: any[] = [],
  products: any[] = []
): string {
  if (!sale) return 'Produto';

  if (Array.isArray(sale.items) && sale.items.length > 0) {
    const names = sale.items.map((it: any) => it?.name).filter(Boolean);
    if (names.length > 0) return names.join(' + ');
  } else if (typeof sale.items === 'string' && sale.items.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(sale.items);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const names = parsed.map((it: any) => it?.name).filter(Boolean);
        if (names.length > 0) return names.join(' + ');
      }
    } catch {
      // ignore
    }
  }

  const iphone = iphones.find((i: any) => i.id === sale.iphone_id);
  if (iphone) return `${iphone.model}${iphone.storage ? ` ${iphone.storage}` : ''}`;

  const consoleObj = consoles.find((c: any) => c.id === sale.console_id);
  if (consoleObj) {
    const cat =
      consoleObj.category === 'tv'
        ? 'TV'
        : consoleObj.category === 'rice_cooker'
          ? 'Panela Elétrica'
          : consoleObj.category === 'outro'
            ? 'Eletro'
            : 'Console';
    return `${cat} ${consoleObj.model}${consoleObj.version ? ` - ${consoleObj.version}` : ''}`;
  }

  const prod = products.find((p: any) => p.id === sale.product_id);
  if (prod?.name) return prod.name;

  if (sale.item_name) return sale.item_name;
  return 'Produto / Aparelho';
}

/**
 * Returns the ORIGINAL installment amount in cents directly from sale principal
 * without compounding, fee inflation, or mutation of sale.sell_price.
 */
export function getOriginalInstallmentCents(sale: any, installmentIndex: number): number {
  const sellPriceCents = Math.max(0, toCents(sale?.sell_price || 0));
  const downPaymentCents = Math.max(0, toCents(sale?.down_payment || 0));
  const financedCents = Math.max(0, sellPriceCents - downPaymentCents);
  const totalCount = Math.max(1, Math.round(Number(sale?.installments) || 1));
  const dist = distributeCents(financedCents, totalCount);
  if (installmentIndex >= 1 && installmentIndex <= dist.length) {
    return dist[installmentIndex - 1];
  }
  return dist[dist.length - 1] || 0;
}

export function resolveTemplateKeyForCalculation(
  calc: Pick<InstallmentBillingCalculation, 'status' | 'chargesApplied' | 'daysOverdue' | 'daysUntilDue'>
): BillingMessageTemplateKey {
  if (calc.status === 'paid') return 'payment_confirmed';
  if (calc.status === 'prolonged_overdue') return 'prolonged_overdue';
  if (calc.status === 'overdue') return 'detailed_overdue';
  if (calc.status === 'within_tolerance') return 'after_tolerance';
  if (calc.status === 'due_today') return 'due_today';
  return 'before_due';
}

/**
 * Computes late fee and simple daily interest for a single installment.
 * Guarantees:
 * - Never charges paid installments (or frozen paid snapshots)
 * - Simple interest ONLY: base = original installment amount (no juros sobre juros, no interest on late fee)
 * - Tolerance window respected (0 fee & 0 interest while daysOverdue <= toleranceDays)
 * - Late fee applied once per installment (never duplicated)
 */
export function calculateInstallmentCharge(
  sale: Sale | any,
  inst: CalculatedInstallment,
  client: Client | any,
  productName: string,
  config: BillingConfig,
  snapshots: InstallmentChargeSnapshot[] = [],
  referenceDate: Date = new Date()
): InstallmentBillingCalculation {
  const id = `${sale.id}_inst_${inst.index}`;
  const totalInstallments = Math.max(1, Math.round(Number(sale.installments) || 1));
  const dueDateDay = startOfDay(inst.dueDate);
  const refDay = startOfDay(referenceDate);
  const daysDiff = differenceInDays(dueDateDay, refDay); // negative when overdue
  const daysOverdue = Math.max(0, -daysDiff);
  const daysUntilDue = Math.max(0, daysDiff);

  const originalCents = getOriginalInstallmentCents(sale, inst.index) || Math.max(0, toCents(inst.expectedAmount));
  const pendingPrincipalCents = Math.max(0, toCents(inst.expectedAmount));
  const paidAmountCents = Math.max(0, toCents(inst.paidAmount));
  const snapshot = snapshots.find(
    (s) => s && (s.id === id || (s.sale_id === sale.id && Number(s.installment_index) === inst.index))
  );

  // Rule 1 & 5: Already paid or frozen snapshot => never accrue ongoing charges
  if (inst.status === 'fully_paid' || (snapshot?.frozen && snapshot.frozen_reason === 'payment_confirmed')) {
    const frozenLateFee = snapshot ? Math.max(0, Number(snapshot.late_fee_applied) || 0) : 0;
    const frozenInterest = snapshot ? Math.max(0, Number(snapshot.interest_applied) || 0) : 0;
    const frozenTotal =
      snapshot && snapshot.total_charged > 0
        ? snapshot.total_charged
        : fromCents(paidAmountCents > 0 ? paidAmountCents : originalCents);

    const baseCalc: InstallmentBillingCalculation = {
      id,
      saleId: sale.id,
      installmentIndex: inst.index,
      totalInstallments,
      clientId: client?.id || sale.client_id || '',
      clientName: client?.name || sale.client_name || 'Cliente Sem Nome',
      clientPhone: client?.phone || '',
      productName,
      dueDate: format(dueDateDay, 'yyyy-MM-dd'),
      originalAmount: fromCents(originalCents),
      paidAmount: fromCents(paidAmountCents),
      pendingPrincipal: 0,
      daysOverdue: snapshot?.days_overdue_at_freeze ?? 0,
      daysUntilDue: 0,
      toleranceDays: config.toleranceDays,
      chargeableDays: 0,
      lateFeeAmount: frozenLateFee,
      dailyInterestAmount: frozenInterest,
      dailyInterestRateApplied: snapshot?.daily_interest_percent_applied ?? 0,
      lateFeePercentApplied: snapshot?.late_fee_percent_applied ?? 0,
      updatedTotal: frozenTotal,
      status: 'paid',
      chargesApplied: frozenLateFee > 0 || frozenInterest > 0,
      frozen: true,
      frozenAt: snapshot?.frozen_at,
      snapshotId: snapshot?.id,
      recommendedTemplate: 'payment_confirmed',
      saleRef: sale,
      clientRef: client,
    };
    return baseCalc;
  }

  let status: InstallmentChargeStatus;
  if (daysDiff > 0) {
    status = 'upcoming';
  } else if (daysDiff === 0) {
    status = 'due_today';
  } else if (daysOverdue <= config.toleranceDays) {
    status = 'within_tolerance';
  } else if (daysOverdue >= config.prolongedOverdueDays) {
    status = 'prolonged_overdue';
  } else {
    status = 'overdue';
  }

  // Charges only apply when billing is enabled AND overdue days strictly exceed toleranceDays
  const withinToleranceOrNotDue = daysOverdue === 0 || daysOverdue <= config.toleranceDays;
  const shouldApplyCharges = Boolean(config.enabled) && !withinToleranceOrNotDue && pendingPrincipalCents > 0;

  let lateFeeCents = 0;
  let dailyInterestCents = 0;
  let chargeableDays = 0;

  if (shouldApplyCharges) {
    // Base strictly equals original installment value (never compound, never on late fee)
    const baseCents = originalCents > 0 ? originalCents : pendingPrincipalCents;

    // Late fee applied once per installment (never duplicated)
    lateFeeCents = Math.round((baseCents * Math.max(0, config.lateFeePercent)) / 100);

    // Simple daily interest strictly proportional to overdue days without capitalization
    chargeableDays = daysOverdue;
    dailyInterestCents = Math.round(
      (baseCents * Math.max(0, config.dailyInterestPercent) * chargeableDays) / 100
    );
  }

  const updatedTotalCents = pendingPrincipalCents + lateFeeCents + dailyInterestCents;

  const result: InstallmentBillingCalculation = {
    id,
    saleId: sale.id,
    installmentIndex: inst.index,
    totalInstallments,
    clientId: client?.id || sale.client_id || '',
    clientName: client?.name || sale.client_name || 'Cliente Sem Nome',
    clientPhone: client?.phone || '',
    productName,
    dueDate: format(dueDateDay, 'yyyy-MM-dd'),
    originalAmount: fromCents(originalCents),
    paidAmount: fromCents(paidAmountCents),
    pendingPrincipal: fromCents(pendingPrincipalCents),
    daysOverdue,
    daysUntilDue,
    toleranceDays: config.toleranceDays,
    chargeableDays,
    lateFeeAmount: fromCents(lateFeeCents),
    dailyInterestAmount: fromCents(dailyInterestCents),
    dailyInterestRateApplied: shouldApplyCharges ? config.dailyInterestPercent : 0,
    lateFeePercentApplied: shouldApplyCharges ? config.lateFeePercent : 0,
    updatedTotal: fromCents(updatedTotalCents),
    status,
    chargesApplied: shouldApplyCharges && (lateFeeCents > 0 || dailyInterestCents > 0),
    frozen: false,
    snapshotId: snapshot?.id,
    recommendedTemplate: 'before_due',
    saleRef: sale,
    clientRef: client,
  };

  result.recommendedTemplate = resolveTemplateKeyForCalculation(result);
  return result;
}

export interface DelinquencyKPIs {
  totalOverdueOriginal: number;
  totalOverdueUpdated: number;
  totalInterestCalculated: number;
  totalLateFees: number;
  delinquentClientsCount: number;
  overdueInstallmentsCount: number;
  dueTodayCount: number;
  withinToleranceCount: number;
  upcomingCount: number;
}

export interface ClientDelinquencyGroup {
  clientId: string;
  clientName: string;
  clientPhone: string;
  clientRef: any;
  overdueInstallments: InstallmentBillingCalculation[];
  allOpenInstallments: InstallmentBillingCalculation[];
  totalOriginalOverdue: number;
  totalLateFees: number;
  totalInterest: number;
  totalUpdatedOverdue: number;
  maxDaysOverdue: number;
}

export interface BillingPortfolioReport {
  allPendingInstallments: InstallmentBillingCalculation[];
  overdueInstallments: InstallmentBillingCalculation[];
  dueTodayInstallments: InstallmentBillingCalculation[];
  withinToleranceInstallments: InstallmentBillingCalculation[];
  paidWithSnapshotInstallments: InstallmentBillingCalculation[];
  clientGroups: ClientDelinquencyGroup[];
  kpis: DelinquencyKPIs;
}

export function buildBillingPortfolioReport(
  sales: any[] = [],
  clients: any[] = [],
  iphones: any[] = [],
  consoles: any[] = [],
  products: any[] = [],
  config: BillingConfig = getBillingConfig(),
  snapshots: InstallmentChargeSnapshot[] = [],
  referenceDate: Date = new Date()
): BillingPortfolioReport {
  const allPending: InstallmentBillingCalculation[] = [];
  const overdueInstallments: InstallmentBillingCalculation[] = [];
  const dueTodayInstallments: InstallmentBillingCalculation[] = [];
  const withinToleranceInstallments: InstallmentBillingCalculation[] = [];
  const paidWithSnapshotInstallments: InstallmentBillingCalculation[] = [];

  const clientIndexes = buildClientLookupIndexes(clients);

  for (const sale of sales || []) {
    if (!sale || !sale.id) continue;
    if (isSaleClientDeleted(sale, clients, clientIndexes)) continue;
    const totalInst = Math.max(1, Math.round(Number(sale.installments) || 1));
    // Include installment/crediario sales (installments > 1 or remaining balance > 0)
    if (totalInst <= 1 && (!sale.installments || Number(sale.installments) <= 1)) {
      const calcSingle = getCalculatedInstallments(sale);
      const hasPendingSingle = calcSingle.some((i) => i.status === 'pending' && i.expectedAmount > 0);
      if (!hasPendingSingle) continue;
    }

    const client = getSaleClient(sale, clients);
    const productName = resolveSaleProductName(sale, iphones, consoles, products);
    const installments = getCalculatedInstallments(sale, undefined, snapshots);

    for (const inst of installments) {
      const calc = calculateInstallmentCharge(
        sale,
        inst,
        client,
        productName,
        config,
        snapshots,
        referenceDate
      );

      if (calc.status === 'paid' || toCents(calc.pendingPrincipal) <= 0) {
        if (calc.frozen && calc.snapshotId) {
          paidWithSnapshotInstallments.push(calc);
        }
        continue;
      }

      allPending.push(calc);

      if (calc.status === 'due_today') {
        dueTodayInstallments.push(calc);
      } else if (calc.status === 'within_tolerance') {
        withinToleranceInstallments.push(calc);
      } else if (calc.status === 'overdue' || calc.status === 'prolonged_overdue') {
        overdueInstallments.push(calc);
      }
    }
  }

  // Group delinquent clients (includes overdue or within_tolerance overdue > 0 days)
  const clientMap = new Map<string, ClientDelinquencyGroup>();
  for (const item of allPending) {
    const key = item.clientId || item.clientName.toLowerCase();
    let group = clientMap.get(key);
    if (!group) {
      group = {
        clientId: item.clientId || key,
        clientName: item.clientName,
        clientPhone: item.clientPhone,
        clientRef: item.clientRef,
        overdueInstallments: [],
        allOpenInstallments: [],
        totalOriginalOverdue: 0,
        totalLateFees: 0,
        totalInterest: 0,
        totalUpdatedOverdue: 0,
        maxDaysOverdue: 0,
      };
      clientMap.set(key, group);
    }
    group.allOpenInstallments.push(item);

    if (item.daysOverdue > 0) {
      group.overdueInstallments.push(item);
      group.maxDaysOverdue = Math.max(group.maxDaysOverdue, item.daysOverdue);
      group.totalOriginalOverdue = fromCents(toCents(group.totalOriginalOverdue) + toCents(item.pendingPrincipal));
      group.totalLateFees = fromCents(toCents(group.totalLateFees) + toCents(item.lateFeeAmount));
      group.totalInterest = fromCents(toCents(group.totalInterest) + toCents(item.dailyInterestAmount));
      group.totalUpdatedOverdue = fromCents(toCents(group.totalUpdatedOverdue) + toCents(item.updatedTotal));
    }
  }

  // Strictly delinquent = installments overdue past or within tolerance with overdue days > 0;
  // KPI counts distinguish "overdue (past tolerance)" vs "within tolerance" vs "due today".
  const delinquentItems = [...overdueInstallments, ...withinToleranceInstallments];
  const delinquentClientKeys = new Set(
    overdueInstallments.map((item) => item.clientId || item.clientName.toLowerCase())
  );

  let totalOriginalCents = 0;
  let totalUpdatedCents = 0;
  let totalInterestCents = 0;
  let totalLateFeesCents = 0;

  for (const item of overdueInstallments) {
    totalOriginalCents += toCents(item.pendingPrincipal);
    totalUpdatedCents += toCents(item.updatedTotal);
    totalInterestCents += toCents(item.dailyInterestAmount);
    totalLateFeesCents += toCents(item.lateFeeAmount);
  }

  // Include principal of withinTolerance installments in overdue KPI only if daysOverdue > 0?
  // Note: within tolerance hasn't incurred charges yet, keeping overdue KPIs unambiguous:
  // "Parcelas vencidas" = overdueInstallments (past tolerance) + withinToleranceCount tracked separately.
  void delinquentItems;

  overdueInstallments.sort((a, b) => b.daysOverdue - a.daysOverdue);
  allPending.sort((a, b) => b.daysOverdue - a.daysOverdue || a.daysUntilDue - b.daysUntilDue);

  const clientGroups = Array.from(clientMap.values())
    .filter((g) => g.overdueInstallments.length > 0)
    .sort((a, b) => b.maxDaysOverdue - a.maxDaysOverdue || b.totalUpdatedOverdue - a.totalUpdatedOverdue);

  return {
    allPendingInstallments: allPending,
    overdueInstallments,
    dueTodayInstallments,
    withinToleranceInstallments,
    paidWithSnapshotInstallments,
    clientGroups,
    kpis: {
      totalOverdueOriginal: fromCents(totalOriginalCents),
      totalOverdueUpdated: fromCents(totalUpdatedCents),
      totalInterestCalculated: fromCents(totalInterestCents),
      totalLateFees: fromCents(totalLateFeesCents),
      delinquentClientsCount: delinquentClientKeys.size,
      overdueInstallmentsCount: overdueInstallments.length,
      dueTodayCount: dueTodayInstallments.length,
      withinToleranceCount: withinToleranceInstallments.length,
      upcomingCount: allPending.filter((i) => i.status === 'upcoming').length,
    },
  };
}

export function renderBillingMessage(
  templateBody: string,
  calc: InstallmentBillingCalculation,
  config: BillingConfig = getBillingConfig(),
  customInstructions?: string
): string {
  const attendantName =
    (typeof window !== 'undefined' ? localStorage.getItem('auto_attendant_name') : null) || 'Karen';
  const pixInfo = resolveEffectivePixInfo(config);
  const dueFormatted = formatDueDateBR(calc.dueDate);
  const instructionsText = (customInstructions ?? config.paymentInstructions ?? DEFAULT_PAYMENT_INSTRUCTIONS).trim();

  return templateBody
    .replace(/\{cliente\}/gi, calc.clientName || 'Cliente')
    .replace(/\{nome\}/gi, calc.clientName || 'Cliente')
    .replace(/\{produto\}/gi, calc.productName || 'Produto')
    .replace(/\{aparelho\}/gi, calc.productName || 'Produto')
    .replace(/\{parcela\}/gi, `${calc.installmentIndex}/${calc.totalInstallments}`)
    .replace(/\{vencimento\}/gi, dueFormatted)
    .replace(/\{dias_atraso\}/gi, String(calc.daysOverdue))
    .replace(/\{dias_tolerancia\}/gi, String(calc.toleranceDays))
    .replace(/\{valor_original\}/gi, formatBRL(calc.originalAmount))
    .replace(/\{multa\}/gi, formatBRL(calc.lateFeeAmount))
    .replace(/\{juros\}/gi, formatBRL(calc.dailyInterestAmount))
    .replace(/\{valor_atualizado\}/gi, formatBRL(calc.updatedTotal))
    .replace(/\{instrucoes\}/gi, instructionsText)
    .replace(/\{pix\}/gi, pixInfo)
    .replace(/\{loja\}/gi, 'GODSHOP')
    .replace(/\{atendente\}/gi, attendantName);
}

export function formatDueDateBR(yyyyMmDd: string): string {
  if (!yyyyMmDd) return '--/--/----';
  const m = yyyyMmDd.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return yyyyMmDd;
}

/**
 * Marks a single pending installment as paid, freezes the charge snapshot so daily interest stops,
 * updates sale payments (preserving original sell_price), syncs public_sales if present, and
 * records an immutable audit event in collection_history.
 */
export async function confirmInstallmentPaymentWithFreeze(params: {
  calc: InstallmentBillingCalculation;
  adminUserId: string;
  adminUserName: string;
  config?: BillingConfig;
}): Promise<{
  updatedSale: any;
  snapshot: InstallmentChargeSnapshot;
  historyEntry: CollectionHistoryRecord;
}> {
  const { calc, adminUserId, adminUserName } = params;
  const config = params.config || getBillingConfig();
  const sale = calc.saleRef;
  const now = new Date().toISOString();

  // Read existing payments map cleanly without altering original sell_price
  let paymentsMap: Record<number, number> = {};
  if (sale?.custom_payments) {
    try {
      paymentsMap =
        typeof sale.custom_payments === 'string'
          ? JSON.parse(sale.custom_payments)
          : { ...sale.custom_payments };
    } catch {
      paymentsMap = {};
    }
  }
  if (Object.keys(paymentsMap).length === 0 && typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(`inst_payments_${sale.id}`);
      if (raw) paymentsMap = JSON.parse(raw);
    } catch {
      // ignore
    }
  }
  if (Object.keys(paymentsMap).length === 0) {
    const totalCount = Math.max(1, Math.round(Number(sale?.installments) || 1));
    const paidCount = Math.max(0, Math.round(Number(sale?.installments_paid) || 0));
    const financed = Math.max(0, toCents(sale?.sell_price || 0) - toCents(sale?.down_payment || 0));
    const dist = distributeCents(financed, totalCount);
    for (let i = 1; i <= totalCount; i++) {
      paymentsMap[i] = i <= paidCount ? fromCents(dist[i - 1]) : 0;
    }
  }

  // Mark target installment principal as paid (do not mutate sale.sell_price or inflate principal with interest)
  const settlePrincipal = calc.pendingPrincipal > 0 ? calc.pendingPrincipal : calc.originalAmount;
  paymentsMap[calc.installmentIndex] = Number(settlePrincipal.toFixed(2));

  const calculatedAfter = getCalculatedInstallments(sale, paymentsMap);
  const countPaid = calculatedAfter.filter((i) => i.status === 'fully_paid').length;
  const serializedPayments = JSON.stringify(paymentsMap);

  if (typeof window !== 'undefined') {
    safeSetLocalStorage(`inst_payments_${sale.id}`, serializedPayments);
    primeCachedLocalJson(`inst_payments_${sale.id}`, serializedPayments, paymentsMap);
  }

  // Immediately clear Android notification bar & future alarms for this paid installment
  cancelBillingNotificationsForInstallment(sale.id, calc.installmentIndex).catch(() => {});

  const updatedSale = await db.sales.update(sale.id, {
    installments_paid: countPaid,
    custom_payments: serializedPayments,
  });

  try {
    const { data: pubRow } = await supabase
      .from('public_sales')
      .select('sale_data, client_name, signature_data, signed_at, signed_ip')
      .eq('id', sale.id)
      .maybeSingle();
    if (pubRow?.sale_data) {
      await supabase.from('public_sales').upsert({
        id: sale.id,
        sale_data: {
          ...pubRow.sale_data,
          sale: {
            ...(pubRow.sale_data.sale || {}),
            installments_paid: countPaid,
            custom_payments: serializedPayments,
          },
        },
        client_name: pubRow.client_name,
        signature_data: pubRow.signature_data,
        signed_at: pubRow.signed_at,
        signed_ip: pubRow.signed_ip,
      });
    }
  } catch {
    // Non-blocking sync
  }

  const snapshot = await db.collection_snapshots.upsert({
    id: `${sale.id}_inst_${calc.installmentIndex}`,
    sale_id: sale.id,
    installment_index: calc.installmentIndex,
    due_date: calc.dueDate,
    original_amount: calc.originalAmount,
    paid_amount: settlePrincipal,
    late_fee_applied: calc.lateFeeAmount,
    interest_applied: calc.dailyInterestAmount,
    total_charged: calc.updatedTotal,
    days_overdue_at_freeze: calc.daysOverdue,
    tolerance_days_applied: config.toleranceDays,
    late_fee_percent_applied: calc.lateFeePercentApplied,
    daily_interest_percent_applied: calc.dailyInterestRateApplied,
    frozen: true,
    frozen_reason: 'payment_confirmed',
    frozen_at: now,
    payment_confirmed_by: adminUserName,
  });

  const confirmTemplates = getBillingTemplates();
  const confirmBody =
    confirmTemplates.find((t) => t.key === 'payment_confirmed')?.body ||
    DEFAULT_BILLING_TEMPLATES.find((t) => t.key === 'payment_confirmed')!.body;
  const renderedConfirmationMsg = renderBillingMessage(confirmBody, calc, config);

  const historyEntry = await db.collection_history.create({
    sale_id: sale.id,
    installment_index: calc.installmentIndex,
    client_id: calc.clientId,
    client_name: calc.clientName,
    client_phone: calc.clientPhone,
    product_name: calc.productName,
    due_date: calc.dueDate,
    days_overdue: calc.daysOverdue,
    original_amount: calc.originalAmount,
    late_fee_amount: calc.lateFeeAmount,
    interest_amount: calc.dailyInterestAmount,
    updated_amount_at_charge: calc.updatedTotal,
    template_key: 'payment_confirmed',
    message_used: renderedConfirmationMsg,
    channel: 'payment_confirmation',
    status: 'payment_confirmed',
    initiated_by_id: adminUserId,
    initiated_by_name: adminUserName,
    initiated_at: now,
    sent_confirmed_at: now,
    sent_confirmed_by: adminUserName,
  });

  return { updatedSale, snapshot, historyEntry };
}
