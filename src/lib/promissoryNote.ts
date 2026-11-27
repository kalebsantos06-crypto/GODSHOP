import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { fromCents, getCalculatedInstallments, getInstallmentDate, getSaleClient, parseLocalDate, toCents } from './dateUtils';
import { formatBRL } from './formatCurrency';
import type {
  DocumentFormalizationRecord,
  PromissoryBundle,
  PromissoryConfig,
  PromissoryCreditorConfig,
  PromissoryExpressConsent,
  PromissoryMode,
  PromissoryNoteItem,
} from '../types';

export const EXPRESS_CONSENT_TEXT =
  'Declaro que tive acesso e oportunidade de ler o Termo de Garantia e a Nota Promissória vinculada à compra, estando ciente das condições de garantia, do valor da dívida, da quantidade de parcelas e de seus respectivos vencimentos. Confirmo minha concordância com os documentos apresentados e autorizo o vínculo da assinatura eletrônica realizada neste ato a ambos os documentos.';

const CREDITOR_STORAGE_KEY = 'godshop_promissory_creditor_config';
const PROMISSORY_CONFIG_PREFIX = 'godshop_promissory_cfg_';
const FORMALIZATION_STATE_PREFIX = 'godshop_formalization_';

// Pure-JS UTF-8 SHA-256 implementation so document hashing works reliably across HTTP, HTTPS, Electron, Capacitor & Node
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Sync(message: string): string {
  const bytes = new TextEncoder().encode(message);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

const UNIDADES = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove'];
const ESPECIAIS = ['dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const DEZENAS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const CENTENAS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];

function groupToWords(n: number): string {
  if (n === 0) return '';
  if (n === 100) return 'cem';

  const c = Math.floor(n / 100);
  const rest = n % 100;
  const d = Math.floor(rest / 10);
  const u = rest % 10;

  const parts: string[] = [];
  if (c > 0) parts.push(CENTENAS[c]);

  if (rest >= 10 && rest <= 19) {
    parts.push(ESPECIAIS[rest - 10]);
  } else {
    if (d > 0) parts.push(DEZENAS[d]);
    if (u > 0) parts.push(UNIDADES[u]);
  }

  return parts.join(' e ');
}

function integerToWords(n: number): string {
  if (n === 0) return 'zero';

  const scales = [
    { singular: '', plural: '' },
    { singular: 'mil', plural: 'mil' },
    { singular: 'milhão', plural: 'milhões' },
    { singular: 'bilhão', plural: 'bilhões' },
  ];

  const groups: number[] = [];
  let temp = Math.floor(n);
  while (temp > 0) {
    groups.push(temp % 1000);
    temp = Math.floor(temp / 1000);
  }

  const parts: string[] = [];
  const partGroupVals: number[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const val = groups[i];
    if (val === 0) continue;

    const words = groupToWords(val);
    if (i === 0) {
      parts.push(words);
    } else if (i === 1) {
      parts.push(`${words} mil`);
    } else {
      const label = val === 1 ? scales[i].singular : scales[i].plural;
      parts.push(`${words} ${label}`);
    }
    partGroupVals.push(val);
  }

  if (parts.length === 1) return parts[0];

  const last = parts[parts.length - 1];
  const lastGroupVal = partGroupVals[partGroupVals.length - 1];
  const beforeLast = parts.slice(0, -1).join(', ');
  // In Brazilian Portuguese, use "e" before the last group if it is < 100 or an exact hundred
  if (lastGroupVal > 0 && (lastGroupVal < 100 || lastGroupVal % 100 === 0)) {
    return `${beforeLast} e ${last}`;
  }
  return `${beforeLast}, ${last}`;
}

export function valorPorExtenso(value: number): string {
  const safeVal = Number.isFinite(value) ? Math.max(0, Number(value.toFixed(2))) : 0;
  const totalCents = Math.round(safeVal * 100);
  const reais = Math.floor(totalCents / 100);
  const centavos = totalCents % 100;

  if (totalCents === 0) return 'zero reais';

  const parts: string[] = [];
  if (reais > 0) {
    const reaisWords = integerToWords(reais);
    const usesDe = reais >= 1000000 && reais % 1000000 === 0;
    const unit = reais === 1 ? 'real' : (usesDe ? 'de reais' : 'reais');
    parts.push(`${reaisWords} ${unit}`);
  }

  if (centavos > 0) {
    const centWords = integerToWords(centavos);
    const unit = centavos === 1 ? 'centavo' : 'centavos';
    parts.push(`${centWords} ${unit}`);
  }

  return parts.join(' e ');
}

export function getDefaultWarrantyTermId(sale: any): string {
  if (sale?.warranty_term_id) return String(sale.warranty_term_id);
  const shortId = String(sale?.id || '000000').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase();
  return `GS-${shortId || 'TERMO'}`;
}

export function loadStoredCreditorConfig(): Partial<PromissoryCreditorConfig> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(CREDITOR_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

export function saveStoredCreditorConfig(cfg: Partial<PromissoryCreditorConfig>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CREDITOR_STORAGE_KEY, JSON.stringify(cfg || {}));
  } catch (e) {}
}

export function resolveCreditorConfig(
  fiscalConfig?: any,
  override?: Partial<PromissoryCreditorConfig>
): PromissoryCreditorConfig {
  const stored = loadStoredCreditorConfig();
  let autoPhone = '';
  if (typeof window !== 'undefined') {
    try {
      autoPhone = localStorage.getItem('auto_store_phone') || '';
    } catch (e) {}
  }

  const fiscalCityState = fiscalConfig?.city
    ? `${fiscalConfig.city}${fiscalConfig.state ? `/${fiscalConfig.state}` : ''}`
    : '';
  const fiscalAddress = [fiscalConfig?.address, fiscalConfig?.neighborhood].filter(Boolean).join(', ');

  return {
    name: (override?.name ?? stored.name ?? fiscalConfig?.business_name ?? 'GODSHOP').toString().trim() || 'GODSHOP',
    representative: (override?.representative ?? stored.representative ?? '').toString().trim(),
    document: (override?.document ?? stored.document ?? fiscalConfig?.cnpj ?? '').toString().trim(),
    phone: (override?.phone ?? stored.phone ?? autoPhone ?? '').toString().trim(),
    email: (override?.email ?? stored.email ?? '').toString().trim(),
    address: (override?.address ?? stored.address ?? fiscalAddress ?? '').toString().trim(),
    cityState: (override?.cityState ?? stored.cityState ?? fiscalCityState ?? '').toString().trim(),
  };
}

export function getStoredPromissoryConfig(saleId?: string): PromissoryConfig | null {
  if (!saleId || typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${PROMISSORY_CONFIG_PREFIX}${saleId}`);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export function saveStoredPromissoryConfig(saleId: string, config: PromissoryConfig) {
  if (!saleId || typeof window === 'undefined') return;
  try {
    localStorage.setItem(`${PROMISSORY_CONFIG_PREFIX}${saleId}`, JSON.stringify(config));
  } catch (e) {}
}

export interface StoredFormalizationState {
  document_version?: number;
  formalization_snapshot?: DocumentFormalizationRecord;
  formalization_history?: DocumentFormalizationRecord[];
  promissory_config?: PromissoryConfig;
}

export function getStoredFormalizationState(saleId?: string): StoredFormalizationState | null {
  if (!saleId || typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${FORMALIZATION_STATE_PREFIX}${saleId}`);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export function saveStoredFormalizationState(saleId: string, state: StoredFormalizationState) {
  if (!saleId || typeof window === 'undefined') return;
  try {
    const existing = getStoredFormalizationState(saleId) || {};
    localStorage.setItem(
      `${FORMALIZATION_STATE_PREFIX}${saleId}`,
      JSON.stringify({ ...existing, ...state })
    );
  } catch (e) {}
}

export function buildClientFullAddress(client: any): string {
  if (!client) return '';
  if (client.address && String(client.address).trim()) {
    const base = String(client.address).trim();
    const cityState = client.city ? `${client.city}${client.state ? `/${client.state}` : ''}` : '';
    return cityState && !base.includes(client.city) ? `${base} - ${cityState}` : base;
  }
  const streetParts = [
    client.street,
    client.number ? `nº ${client.number}` : '',
    client.complement ? `(${client.complement})` : '',
    client.neighborhood ? `- ${client.neighborhood}` : '',
    client.city ? `${client.city}${client.state ? `/${client.state}` : ''}` : '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  return streetParts;
}

export function buildProductSummary(
  sale: any,
  products: any[] = [],
  singleProductFallback?: any
): PromissoryNoteItem['productSummary'] {
  const items: PromissoryNoteItem['productSummary']['items'] = [];

  const parsedItems = Array.isArray(sale?.items)
    ? sale.items
    : typeof sale?.items === 'string'
      ? (() => {
          try {
            const p = JSON.parse(sale.items);
            return Array.isArray(p) ? p : [];
          } catch {
            return [];
          }
        })()
      : [];

  const sourceList = parsedItems.length > 0 ? parsedItems : products;

  if (sourceList && sourceList.length > 0) {
    for (const it of sourceList) {
      if (!it) continue;
      const name = it.name || it.model || 'Equipamento';
      const identifier = it.imei || it.serial_number || it.serial || undefined;
      const extraParts = [it.storage, it.color, it.version].filter(Boolean).join(' • ');
      items.push({
        name,
        identifier,
        condition: it.condition,
        details: extraParts || undefined,
      });
    }
  } else if (singleProductFallback) {
    items.push({
      name: singleProductFallback.name || singleProductFallback.model || sale?.item_name || 'Equipamento',
      identifier: singleProductFallback.imei || singleProductFallback.serial_number || singleProductFallback.details?.imei,
      condition: singleProductFallback.condition,
      details: [singleProductFallback.storage, singleProductFallback.color, singleProductFallback.version]
        .filter(Boolean)
        .join(' • ') || undefined,
    });
  } else if (sale?.item_name) {
    items.push({
      name: sale.item_name,
    });
  }

  const title = items.map((i) => i.name).join(' + ') || 'Equipamento GODSHOP';
  return { title, items };
}

export function evaluateSalePromissoryEligibility(sale: any): {
  eligible: boolean;
  reason: string;
  sellPrice: number;
  downPayment: number;
  financedBalance: number;
  installmentsCount: number;
  validationErrors: string[];
} {
  if (!sale) {
    return {
      eligible: false,
      reason: 'Venda não encontrada.',
      sellPrice: 0,
      downPayment: 0,
      financedBalance: 0,
      installmentsCount: 1,
      validationErrors: ['Venda não encontrada.'],
    };
  }

  const rawSellPrice = Number(sale.sell_price || 0);
  const rawDownPayment = Number(sale.down_payment || 0);
  const sellPriceCents = toCents(rawSellPrice);
  const downPaymentCents = toCents(rawDownPayment);
  const sellPrice = fromCents(sellPriceCents);
  const downPayment = fromCents(downPaymentCents);
  const installmentsCount = Math.max(1, Math.round(Number(sale.installments) || 1));
  const financedBalanceCents = Math.max(0, sellPriceCents - downPaymentCents);
  const financedBalance = fromCents(financedBalanceCents);
  const paymentMethodStr = String(sale.payment_method || '').toLowerCase();
  const isPromissoryOrCarneMethod =
    paymentMethodStr.includes('promiss') ||
    paymentMethodStr.includes('carnê') ||
    paymentMethodStr.includes('carne') ||
    paymentMethodStr.includes('parcelad');

  const validationErrors: string[] = [];
  if (!Number.isFinite(rawSellPrice) || sellPriceCents <= 0) {
    validationErrors.push('Valor total da venda deve ser maior que zero.');
  }
  if (!Number.isFinite(rawDownPayment) || rawDownPayment < 0) {
    validationErrors.push('Valor de entrada não pode ser negativo.');
  }
  if (downPaymentCents > sellPriceCents) {
    validationErrors.push('O valor de entrada não pode ser maior que o valor total da venda.');
  }

  if (validationErrors.length > 0) {
    return {
      eligible: false,
      reason: validationErrors[0],
      sellPrice,
      downPayment,
      financedBalance: Math.max(0, financedBalance),
      installmentsCount,
      validationErrors,
    };
  }

  if (financedBalanceCents <= 0) {
    return {
      eligible: false,
      reason: 'Venda sem saldo devedor restante (quitada no ato).',
      sellPrice,
      downPayment,
      financedBalance: 0,
      installmentsCount,
      validationErrors: [],
    };
  }

  if (installmentsCount <= 1 && !isPromissoryOrCarneMethod) {
    return {
      eligible: false,
      reason: 'Venda à vista em parcela única — dispensa Nota Promissória.',
      sellPrice,
      downPayment,
      financedBalance,
      installmentsCount,
      validationErrors: [],
    };
  }

  return {
    eligible: true,
    reason: 'Venda parcelada com saldo devedor a formalizar.',
    sellPrice,
    downPayment,
    financedBalance,
    installmentsCount,
    validationErrors: [],
  };
}

export interface BuildPromissoryBundleParams {
  sale: any;
  client?: any;
  clients?: any[];
  products?: any[];
  singleProduct?: any;
  warrantyMonths?: number;
  warrantyStartDate?: string;
  warrantyEndDate?: string;
  fiscalConfig?: any;
  config?: Partial<PromissoryConfig>;
  customPayments?: { [key: number]: number } | string;
}

export function buildPromissoryBundle(params: BuildPromissoryBundleParams): PromissoryBundle {
  const {
    sale,
    client: directClient,
    clients = [],
    products = [],
    singleProduct,
    warrantyMonths = 3,
    warrantyStartDate,
    warrantyEndDate,
    fiscalConfig,
    config: configOverride,
    customPayments,
  } = params;

  const storedConfig = getStoredPromissoryConfig(sale?.id);
  const storedFormState = getStoredFormalizationState(sale?.id);

  const effectiveConfig: PromissoryConfig = {
    mode:
      configOverride?.mode ||
      sale?.promissory_config?.mode ||
      storedConfig?.mode ||
      storedFormState?.promissory_config?.mode ||
      'per_installment',
    includePaidInstallments:
      configOverride?.includePaidInstallments ??
      sale?.promissory_config?.includePaidInstallments ??
      storedConfig?.includePaidInstallments ??
      false,
    singleDueDate:
      configOverride?.singleDueDate ||
      sale?.promissory_config?.singleDueDate ||
      storedConfig?.singleDueDate,
    creditorOverride:
      configOverride?.creditorOverride ||
      sale?.promissory_config?.creditorOverride ||
      storedConfig?.creditorOverride,
  };

  const eligibility = evaluateSalePromissoryEligibility(sale);
  const resolvedClient = directClient || getSaleClient(sale, clients) || { name: sale?.client_name || 'Cliente' };
  const creditor = resolveCreditorConfig(fiscalConfig, effectiveConfig.creditorOverride);
  const warrantyTermId = getDefaultWarrantyTermId(sale);
  const version = Math.max(
    1,
    Number(sale?.document_version || storedFormState?.document_version || 1)
  );
  const issueDate = sale?.sale_date
    ? format(parseLocalDate(sale.sale_date), 'yyyy-MM-dd')
    : format(new Date(), 'yyyy-MM-dd');
  const shortSaleCode = String(sale?.id || '000000')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 6)
    .toUpperCase();

  const productSummary = buildProductSummary(sale, products, singleProduct);
  const debtor = {
    id: resolvedClient?.id,
    name: resolvedClient?.name || sale?.client_name || 'Cliente não identificado',
    cpf: resolvedClient?.cpf || sale?.client_cpf || '',
    phone: resolvedClient?.phone || sale?.client_phone || '',
    email: resolvedClient?.email || sale?.client_email || '',
    address: buildClientFullAddress(resolvedClient),
  };

  const saleSummary = {
    saleDate: issueDate,
    totalPrice: eligibility.sellPrice,
    downPayment: eligibility.downPayment,
    financedBalance: eligibility.financedBalance,
    paymentMethod: sale?.payment_method || 'Não informado',
    installmentsCount: eligibility.installmentsCount,
    installmentFrequency: sale?.installment_frequency || 'Mensal',
  };

  if (!eligibility.eligible) {
    const emptyPayload = JSON.stringify({
      saleId: sale?.id || '',
      warrantyTermId,
      version,
      eligible: false,
      sellPrice: eligibility.sellPrice,
      downPayment: eligibility.downPayment,
      warrantyMonths,
      warrantyStartDate,
      warrantyEndDate,
      debtorCpf: debtor.cpf,
      debtorName: debtor.name,
      productTitle: productSummary.title,
    });
    return {
      hasPromissory: false,
      reason: eligibility.reason,
      validationErrors: eligibility.validationErrors,
      mode: effectiveConfig.mode,
      includePaidInstallments: Boolean(effectiveConfig.includePaidInstallments),
      saleId: String(sale?.id || ''),
      warrantyTermId,
      version,
      issueDate,
      sellPrice: eligibility.sellPrice,
      downPayment: eligibility.downPayment,
      financedBalance: eligibility.financedBalance,
      totalPendingDebt: 0,
      installmentsCount: eligibility.installmentsCount,
      installmentFrequency: saleSummary.installmentFrequency,
      notes: [],
      creditor,
      documentHash: sha256Sync(emptyPayload),
      canonicalPayload: emptyPayload,
    };
  }

  const calculated = getCalculatedInstallments(sale, customPayments);
  const eligibleInstallments = effectiveConfig.includePaidInstallments
    ? calculated
    : calculated.filter((inst) => inst.status === 'pending' && inst.expectedAmount > 0.005);

  const notes: PromissoryNoteItem[] = [];
  let totalPendingDebt = 0;

  if (eligibleInstallments.length === 0) {
    // All installments already paid and includePaidInstallments is false -> nothing pending to issue
    const settledPayload = JSON.stringify({
      saleId: sale?.id || '',
      warrantyTermId,
      version,
      hasPromissory: false,
      reason: 'Todas as parcelas já estão quitadas.',
      sellPrice: eligibility.sellPrice,
      downPayment: eligibility.downPayment,
    });
    return {
      hasPromissory: false,
      reason: 'Todas as parcelas já estão quitadas.',
      validationErrors: [],
      mode: effectiveConfig.mode,
      includePaidInstallments: Boolean(effectiveConfig.includePaidInstallments),
      saleId: String(sale?.id || ''),
      warrantyTermId,
      version,
      issueDate,
      sellPrice: eligibility.sellPrice,
      downPayment: eligibility.downPayment,
      financedBalance: eligibility.financedBalance,
      totalPendingDebt: 0,
      installmentsCount: eligibility.installmentsCount,
      installmentFrequency: saleSummary.installmentFrequency,
      notes: [],
      creditor,
      documentHash: sha256Sync(settledPayload),
      canonicalPayload: settledPayload,
    };
  }

  if (effectiveConfig.mode === 'single') {
    const sumPendingCents = calculated
      .filter((i) => i.status === 'pending')
      .reduce((acc, inst) => acc + toCents(inst.expectedAmount || 0), 0);
    const sumPaidCents = calculated
      .reduce((acc, inst) => acc + toCents(inst.paidAmount || 0), 0);
    const sumCents = eligibleInstallments.reduce(
      (acc, inst) => acc + toCents(inst.expectedAmount || 0),
      0
    );
    const singleAmount = fromCents(sumCents);
    totalPendingDebt = fromCents(sumPendingCents);
    const lastInstallment = eligibleInstallments[eligibleInstallments.length - 1];
    const resolvedDueDate = effectiveConfig.singleDueDate
      ? format(parseLocalDate(effectiveConfig.singleDueDate), 'yyyy-MM-dd')
      : format(lastInstallment?.dueDate || getInstallmentDate(sale, eligibility.installmentsCount), 'yyyy-MM-dd');
    const allSettled = calculated.length > 0 && calculated.every((i) => i.status === 'fully_paid');

    notes.push({
      id: `NP-${shortSaleCode}-V${version}-UNICA`,
      noteNumber: `${shortSaleCode}-U/V${version}`,
      totalNotes: 1,
      installmentIndex: 1,
      isSingleNote: true,
      amount: singleAmount,
      amountExtenso: valorPorExtenso(singleAmount),
      dueDate: resolvedDueDate,
      issueDate,
      status: allSettled ? 'fully_paid' : 'pending',
      isPaid: allSettled,
      paidAmount: fromCents(sumPaidCents),
      saleId: String(sale.id),
      warrantyTermId,
      version,
      creditor,
      debtor,
      productSummary,
      saleSummary,
    });
  } else {
    // Per installment mode with exact integer-cent reconciliation
    const pendingSumCents = calculated
      .filter((inst) => inst.status === 'pending')
      .reduce((acc, inst) => acc + toCents(inst.expectedAmount || 0), 0);
    totalPendingDebt = fromCents(pendingSumCents);
    const effectiveTotalCount = Math.max(
      eligibility.installmentsCount,
      ...calculated.map((c) => c.index)
    );

    eligibleInstallments.forEach((inst) => {
      const amtCents = toCents(inst.expectedAmount || 0);
      const amt = fromCents(amtCents);
      const padIdx = String(inst.index).padStart(2, '0');
      const padTotal = String(effectiveTotalCount).padStart(2, '0');
      notes.push({
        id: `NP-${shortSaleCode}-V${version}-${padIdx}`,
        noteNumber: `${shortSaleCode}-${padIdx}/${padTotal}-V${version}`,
        totalNotes: eligibleInstallments.length,
        installmentIndex: inst.index,
        isSingleNote: false,
        amount: amt,
        amountExtenso: valorPorExtenso(amt),
        dueDate: format(inst.dueDate, 'yyyy-MM-dd'),
        issueDate,
        status: inst.status,
        isPaid: inst.status === 'fully_paid',
        paidAmount: fromCents(toCents(inst.paidAmount || 0)),
        saleId: String(sale.id),
        warrantyTermId,
        version,
        creditor,
        debtor,
        productSummary,
        saleSummary: {
          ...saleSummary,
          installmentsCount: effectiveTotalCount,
        },
      });
    });
  }

  const canonicalPayload = JSON.stringify({
    saleId: String(sale.id),
    clientId: String(debtor.id || sale.client_id || ''),
    warrantyTermId,
    version,
    mode: effectiveConfig.mode,
    includePaidInstallments: Boolean(effectiveConfig.includePaidInstallments),
    sellPrice: eligibility.sellPrice,
    downPayment: eligibility.downPayment,
    financedBalance: eligibility.financedBalance,
    totalPendingDebt,
    installmentsCount: eligibility.installmentsCount,
    installmentFrequency: saleSummary.installmentFrequency,
    firstInstallmentDate: sale.first_installment_date || null,
    warrantyMonths,
    debtor: {
      name: debtor.name,
      cpf: debtor.cpf,
      address: debtor.address,
    },
    creditor: {
      name: creditor.name,
      document: creditor.document,
      cityState: creditor.cityState,
    },
    productTitle: productSummary.title,
    notes: notes.map((n) => ({
      id: n.id,
      installmentIndex: n.installmentIndex,
      amount: n.amount,
      dueDate: n.dueDate,
    })),
  });

  const documentHash = sha256Sync(canonicalPayload);

  return {
    hasPromissory: notes.length > 0,
    reason: eligibility.reason,
    validationErrors: [],
    mode: effectiveConfig.mode,
    includePaidInstallments: Boolean(effectiveConfig.includePaidInstallments),
    saleId: String(sale.id),
    warrantyTermId,
    version,
    issueDate,
    sellPrice: eligibility.sellPrice,
    downPayment: eligibility.downPayment,
    financedBalance: eligibility.financedBalance,
    totalPendingDebt,
    installmentsCount: eligibility.installmentsCount,
    installmentFrequency: saleSummary.installmentFrequency,
    notes,
    creditor,
    documentHash,
    canonicalPayload,
  };
}

export function createFormalizationRecord(params: {
  bundle: PromissoryBundle;
  sale: any;
  client?: any;
  signerName: string;
  signatureData: string;
  signedAt: string;
  signedIp?: string;
  clientPhoto?: string | null;
  clientPhotoCapturedAt?: string | null;
  expressConsentConfirmed: boolean;
  expressConsentText?: string;
  witness1_name?: string | null;
  witness1_cpf?: string | null;
  witness1_signature?: string | null;
  witness2_name?: string | null;
  witness2_cpf?: string | null;
  witness2_signature?: string | null;
}): DocumentFormalizationRecord {
  const {
    bundle,
    sale,
    client,
    signerName,
    signatureData,
    signedAt,
    signedIp,
    clientPhoto,
    clientPhotoCapturedAt,
    expressConsentConfirmed,
    expressConsentText = EXPRESS_CONSENT_TEXT,
    witness1_name,
    witness1_cpf,
    witness1_signature,
    witness2_name,
    witness2_cpf,
    witness2_signature,
  } = params;

  const shortSaleCode = String(bundle.saleId || 'SALE')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toUpperCase();

  const expressConsent: PromissoryExpressConsent | undefined = bundle.hasPromissory
    ? {
        confirmed: Boolean(expressConsentConfirmed),
        text: expressConsentText,
        confirmedAt: signedAt,
        documentVersion: bundle.version,
        documentHash: bundle.documentHash,
      }
    : undefined;

  return {
    formalizationId: `FORM-${shortSaleCode}-V${bundle.version}-${Date.now().toString(36).toUpperCase()}`,
    version: bundle.version,
    saleId: bundle.saleId,
    clientId: String(client?.id || sale?.client_id || ''),
    warrantyTermId: bundle.warrantyTermId,
    promissoryNoteIds: bundle.notes.map((n) => n.id),
    documentHash: bundle.documentHash,
    signedAt,
    signedIp: signedIp || 'IP desconhecido',
    signerName: signerName || client?.name || 'Cliente',
    signatureData,
    client_photo: clientPhoto || undefined,
    client_photo_captured_at: clientPhotoCapturedAt || undefined,
    witness1_name: witness1_name || null,
    witness1_cpf: witness1_cpf || null,
    witness1_signature: witness1_signature || null,
    witness2_name: witness2_name || null,
    witness2_cpf: witness2_cpf || null,
    witness2_signature: witness2_signature || null,
    expressConsent,
    financialSnapshot: {
      sellPrice: bundle.sellPrice,
      downPayment: bundle.downPayment,
      financedBalance: bundle.financedBalance,
      installmentsCount: bundle.installmentsCount,
      installmentFrequency: bundle.installmentFrequency,
      firstInstallmentDate: sale?.first_installment_date || null,
      mode: bundle.mode,
      notes: bundle.notes.map((n) => ({
        id: n.id,
        installmentIndex: n.installmentIndex,
        amount: n.amount,
        dueDate: n.dueDate,
      })),
    },
    bundleSnapshot: bundle,
    status: 'active',
  };
}

export interface FormalizationIntegrityResult {
  status: 'unsigned' | 'legacy_signed' | 'formalized_valid' | 'modified_after_signature';
  label: string;
  description: string;
  mismatchFields: string[];
  snapshot?: DocumentFormalizationRecord;
}

export function checkFormalizationIntegrity(
  sale: any,
  currentBundle: PromissoryBundle,
  explicitSnapshot?: DocumentFormalizationRecord | null,
  hasSignature?: boolean
): FormalizationIntegrityResult {
  const storedState = getStoredFormalizationState(sale?.id);
  const snapshot =
    explicitSnapshot ||
    sale?.formalization_snapshot ||
    storedState?.formalization_snapshot ||
    null;

  const signaturePresent = Boolean(
    hasSignature || sale?.signature_data || sale?.signed_at || snapshot?.signatureData
  );

  if (!snapshot) {
    if (signaturePresent) {
      return {
        status: 'legacy_signed',
        label: 'Assinado (Compatibilidade)',
        description: 'Venda assinada anteriormente em formato legado, preservada com compatibilidade total.',
        mismatchFields: [],
      };
    }
    return {
      status: 'unsigned',
      label: 'Aguardando Assinatura',
      description: currentBundle.hasPromissory
        ? 'Termo de Garantia e Nota Promissória prontos para formalização única pelo cliente.'
        : 'Termo de Garantia pronto para assinatura do cliente.',
      mismatchFields: [],
    };
  }

  // If snapshot is from an earlier version and we already issued a newer version awaiting signature:
  if (snapshot.status === 'superseded' || Number(currentBundle.version) > Number(snapshot.version)) {
    return {
      status: 'unsigned',
      label: `Nova Versão (v${currentBundle.version}) Pendente`,
      description: `A versão anterior (v${snapshot.version}) foi arquivada no histórico. Aguardando nova assinatura para a versão v${currentBundle.version}.`,
      mismatchFields: [],
      snapshot,
    };
  }

  // Compare critical financial and document terms against the signed snapshot
  const mismatchFields: string[] = [];
  const snapFin = snapshot.financialSnapshot;

  if (snapFin) {
    if (Math.abs(Number(snapFin.sellPrice) - Number(currentBundle.sellPrice)) > 0.01) {
      mismatchFields.push('Valor total da venda');
    }
    if (Math.abs(Number(snapFin.downPayment) - Number(currentBundle.downPayment)) > 0.01) {
      mismatchFields.push('Valor de entrada');
    }
    if (Number(snapFin.installmentsCount) !== Number(currentBundle.installmentsCount)) {
      mismatchFields.push('Quantidade de parcelas');
    }
    if (
      String(snapFin.installmentFrequency || 'Mensal') !==
      String(currentBundle.installmentFrequency || 'Mensal')
    ) {
      mismatchFields.push('Periodicidade das parcelas');
    }
    const snapFirst = snapFin.firstInstallmentDate
      ? format(parseLocalDate(snapFin.firstInstallmentDate), 'yyyy-MM-dd')
      : null;
    const currFirst = sale?.first_installment_date
      ? format(parseLocalDate(sale.first_installment_date), 'yyyy-MM-dd')
      : null;
    if (snapFirst !== currFirst) {
      mismatchFields.push('Data da 1ª parcela');
    }
    if (snapFin.mode !== currentBundle.mode) {
      mismatchFields.push('Modalidade da Nota Promissória');
    }

    // Check due dates or amounts of pending notes (ignoring notes that only transitioned to paid during normal collection!)
    const snapNotesMap = new Map<
      number,
      { id: string; installmentIndex: number; amount: number; dueDate: string }
    >(
      (snapFin.notes || []).map((n) => [n.installmentIndex, n])
    );
    for (const currNote of currentBundle.notes) {
      const prev = snapNotesMap.get(currNote.installmentIndex);
      if (prev) {
        if (Math.abs(Number(prev.amount) - Number(currNote.amount)) > 0.01) {
          mismatchFields.push(`Valor da ${currNote.installmentIndex}ª parcela`);
        }
        if (prev.dueDate !== currNote.dueDate) {
          mismatchFields.push(`Vencimento da ${currNote.installmentIndex}ª parcela`);
        }
      } else if (snapFin.mode === currentBundle.mode) {
        mismatchFields.push(`Parcela ${currNote.installmentIndex}`);
      }
    }
  }

  if (mismatchFields.length > 0) {
    return {
      status: 'modified_after_signature',
      label: 'Alterada Após Formalização',
      description:
        'Os valores, parcelas ou vencimentos foram alterados após a assinatura. A versão assinada anterior foi preservada e uma nova formalização é recomendada.',
      mismatchFields: Array.from(new Set(mismatchFields)),
      snapshot,
    };
  }

  return {
    status: 'formalized_valid',
    label: `Formalizado (v${snapshot.version})`,
    description:
      snapshot.expressConsent?.confirmed
        ? 'Termo de Garantia e Nota Promissória formalizados com assinatura única e confirmação expressa.'
        : 'Documento formalizado e íntegro.',
    mismatchFields: [],
    snapshot,
  };
}

export function formatLongDatePtBR(dateStr: string | Date): string {
  try {
    const d = typeof dateStr === 'string' ? parseLocalDate(dateStr) : dateStr;
    return format(d, "dd 'de' MMMM 'de' yyyy", { locale: ptBR });
  } catch (e) {
    return String(dateStr);
  }
}

export function formatShortDatePtBR(dateStr: string | Date): string {
  try {
    const d = typeof dateStr === 'string' ? parseLocalDate(dateStr) : dateStr;
    return format(d, 'dd/MM/yyyy', { locale: ptBR });
  } catch (e) {
    return String(dateStr);
  }
}

export interface PromissoryCentralTextParts {
  shortDueDate: string;
  creditorName: string;
  creditorRepresentative?: string;
  creditorDocument?: string;
  amountFormatted: string;
  amountExtenso: string;
  installmentLabel: string;
  shortSaleCode: string;
  plaza?: string;
  isSingleNote: boolean;
}

export function getPromissoryCentralParts(note: PromissoryNoteItem): PromissoryCentralTextParts {
  const padIdx = String(note.installmentIndex).padStart(2, '0');
  const padTotal = String(note.saleSummary.installmentsCount).padStart(2, '0');
  const shortSaleCode = (note.saleId || '').split('-')[0].toUpperCase() || 'VENDA';

  return {
    shortDueDate: formatShortDatePtBR(note.dueDate),
    creditorName: note.creditor.name || 'GODSHOP',
    creditorRepresentative: note.creditor.representative || undefined,
    creditorDocument: note.creditor.document || undefined,
    amountFormatted: formatBRL(note.amount),
    amountExtenso: note.amountExtenso,
    installmentLabel: `${padIdx}/${padTotal}`,
    shortSaleCode,
    plaza: note.creditor.cityState || undefined,
    isSingleNote: Boolean(note.isSingleNote),
  };
}

export function formatPromissoryCentralText(note: PromissoryNoteItem): string {
  const p = getPromissoryCentralParts(note);
  const creditorClause = `${p.creditorName}${p.creditorRepresentative ? ` (rep. ${p.creditorRepresentative})` : ''}${p.creditorDocument ? `, inscrito(a) no CPF/CNPJ sob o nº ${p.creditorDocument}` : ''}`;
  const plazaClause = p.plaza ? `, pagável na praça de ${p.plaza}` : '';

  if (p.isSingleNote) {
    return `Na data de vencimento indicada neste título (${p.shortDueDate}), pagarei à ${creditorClause}, ou à sua ordem, a quantia total de ${p.amountFormatted} (${p.amountExtenso}), em moeda corrente nacional, referente à obrigação decorrente da compra identificada neste documento (Venda #${p.shortSaleCode})${plazaClause}.`;
  }

  return `Na data de vencimento indicada neste título (${p.shortDueDate}), pagarei à ${creditorClause}, ou à sua ordem, a quantia de ${p.amountFormatted} (${p.amountExtenso}), em moeda corrente nacional, referente à parcela ${p.installmentLabel} da obrigação decorrente da compra identificada neste documento (Venda #${p.shortSaleCode})${plazaClause}.`;
}

/**
 * Overlays live installment settlement state (from Gerenciar Parcelas) onto any PromissoryBundle
 * (including frozen formalized snapshots) so settled installments appear immediately as
 * quitadas e pagas without mutating signed historical terms or document hashes.
 */
export function syncBundleWithSalePayments(
  bundle: PromissoryBundle,
  sale: any,
  customPayments?: { [key: number]: number } | string
): PromissoryBundle {
  if (!bundle || !sale) return bundle;

  const calculated = getCalculatedInstallments(sale, customPayments);
  if (calculated.length === 0) return bundle;

  const byIndex = new Map(calculated.map((inst) => [inst.index, inst]));
  const pendingSumCents = calculated
    .filter((inst) => inst.status === 'pending')
    .reduce((acc, inst) => acc + toCents(inst.expectedAmount || 0), 0);
  const totalPaidCents = calculated.reduce(
    (acc, inst) => acc + toCents(inst.paidAmount || 0),
    0
  );
  const allSettled = calculated.length > 0 && calculated.every((inst) => inst.status === 'fully_paid');

  const updatedNotes = bundle.notes.map((note) => {
    if (note.isSingleNote) {
      return {
        ...note,
        status: (allSettled ? 'fully_paid' : 'pending') as 'fully_paid' | 'pending',
        isPaid: allSettled,
        paidAmount: fromCents(totalPaidCents),
      };
    }

    const calc = byIndex.get(note.installmentIndex);
    if (!calc) return note;

    const settled = calc.status === 'fully_paid';
    return {
      ...note,
      status: calc.status,
      isPaid: settled,
      paidAmount: fromCents(toCents(calc.paidAmount || 0)),
    };
  });

  return {
    ...bundle,
    notes: updatedNotes,
    totalPendingDebt: fromCents(pendingSumCents),
  };
}
