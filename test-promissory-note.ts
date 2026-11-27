// Automated test suite for GODSHOP Integrated Promissory Note + Warranty Term System

const memStore: Record<string, string> = {};
(global as any).window = {
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
  indexedDB: null,
};
(global as any).localStorage = {
  getItem: (k: string) => memStore[k] || null,
  setItem: (k: string, v: string) => {
    memStore[k] = v;
  },
  removeItem: (k: string) => {
    delete memStore[k];
  },
  clear: () => {
    Object.keys(memStore).forEach((k) => delete memStore[k]);
  },
};
(global as any).navigator = { onLine: false };

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { format } from 'date-fns';
import {
  distributeCents,
  fromCents,
  getCalculatedInstallments,
  getDefaultFirstInstallmentDate,
  getInstallmentDate,
  getInstallmentScheduleSummary,
  toCents,
} from './src/lib/dateUtils';
import {
  EXPRESS_CONSENT_TEXT,
  buildPromissoryBundle,
  checkFormalizationIntegrity,
  createFormalizationRecord,
  evaluateSalePromissoryEligibility,
  formatPromissoryCentralText,
  sha256Sync,
  syncBundleWithSalePayments,
  valorPorExtenso,
} from './src/lib/promissoryNote';
import { SinglePromissoryCard } from './src/components/PromissoryNoteDocument';
import { mergeFinancialSaleData } from './src/services/syncQueue';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

const baseClient = {
  id: 'cli-001',
  name: 'Julia Ferreira Barro',
  cpf: '123.456.789-00',
  phone: '(31) 99999-8888',
  street: 'Rua das Flores',
  number: '120',
  neighborhood: 'Centro',
  city: 'Belo Horizonte',
  state: 'MG',
};

const baseProduct = {
  id: 'iph-001',
  name: 'iPhone 15 Pro Max',
  model: 'iPhone 15 Pro Max',
  storage: '256GB',
  color: 'Titânio Natural',
  imei: '356987112233445',
  condition: 'seminovo',
};

let passed = 0;
const totalTests = 14;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`🟢 [PASS] ${name}`);
}

console.log('===========================================================');
console.log('  GODSHOP - TESTES DO SISTEMA INTEGRADO DE NOTA PROMISSÓRIA ');
console.log('===========================================================\n');

test('1. Venda à vista (PIX 1x) não gera Nota Promissória', () => {
  const cashSale = {
    id: 'sale-cash-01',
    warranty_term_id: 'GS-2026-CASH1',
    client_id: baseClient.id,
    sell_price: 4500,
    down_payment: 0,
    installments: 1,
    payment_method: 'PIX',
    sale_date: '2026-11-20',
  };
  const bundle = buildPromissoryBundle({
    sale: cashSale,
    client: baseClient,
    singleProduct: baseProduct,
  });
  assert(bundle.hasPromissory === false, 'Venda à vista não deve gerar promissória');
  assert(bundle.notes.length === 0, 'Lista de notas deve estar vazia');
  assert(bundle.warrantyTermId === 'GS-2026-CASH1', 'Termo de Garantia deve ser preservado');
});

test('2. Venda quitada integralmente na entrada (down_payment === sell_price) não gera promissória', () => {
  const settledAtStart = {
    id: 'sale-settled-start',
    client_id: baseClient.id,
    sell_price: 2000,
    down_payment: 2000,
    installments: 4,
    payment_method: 'Cartão',
    sale_date: '2026-11-20',
  };
  const bundle = buildPromissoryBundle({
    sale: settledAtStart,
    client: baseClient,
    singleProduct: baseProduct,
  });
  assert(bundle.hasPromissory === false, 'Sem saldo devedor não deve gerar promissória');
  assert(bundle.financedBalance === 0, 'Saldo financiado deve ser 0');
});

test('3. Valor por extenso completo e gramaticalmente preciso em reais e centavos', () => {
  assert(valorPorExtenso(1) === 'um real', `Got ${valorPorExtenso(1)}`);
  assert(valorPorExtenso(0.5) === 'cinquenta centavos', `Got ${valorPorExtenso(0.5)}`);
  assert(valorPorExtenso(100) === 'cem reais', `Got ${valorPorExtenso(100)}`);
  assert(valorPorExtenso(2.01) === 'dois reais e um centavo', `Got ${valorPorExtenso(2.01)}`);
  assert(
    valorPorExtenso(107.33) === 'cento e sete reais e trinta e três centavos',
    `Got ${valorPorExtenso(107.33)}`
  );
  assert(
    valorPorExtenso(1234.56) === 'um mil, duzentos e trinta e quatro reais e cinquenta e seis centavos',
    `Got ${valorPorExtenso(1234.56)}`
  );
  assert(valorPorExtenso(1000000) === 'um milhão de reais', `Got ${valorPorExtenso(1000000)}`);
  assert(
    valorPorExtenso(1200000) === 'um milhão e duzentos mil reais',
    `Expected "um milhão e duzentos mil reais", got "${valorPorExtenso(1200000)}"`
  );
  assert(
    valorPorExtenso(1050000) === 'um milhão e cinquenta mil reais',
    `Expected "um milhão e cinquenta mil reais", got "${valorPorExtenso(1050000)}"`
  );
  assert(
    valorPorExtenso(1610.05) === 'um mil, seiscentos e dez reais e cinco centavos',
    `Got ${valorPorExtenso(1610.05)}`
  );
});

test('4. Caso real R$ 1.610,00 / 15: distribuição exata em centavos (5x R$ 107,34 + 10x R$ 107,33 = R$ 1.610,00)', () => {
  const dist1610 = distributeCents(161000, 15);
  assert(dist1610.length === 15, 'Deve conter 15 parcelas');
  assert(
    dist1610.filter((c) => c === 10733).length === 10,
    'distributeCents: quantidade de parcelas de R$ 107,33 deve ser exatamente 10'
  );
  assert(
    dist1610.filter((c) => c === 10734).length === 5,
    'distributeCents: quantidade de parcelas de R$ 107,34 deve ser exatamente 5'
  );
  assert(
    dist1610.reduce((a, b) => a + b, 0) === 161000,
    'distributeCents: soma em centavos deve ser exatamente 161000'
  );

  const saleJulia = {
    id: 'sale-julia-1610',
    client_id: baseClient.id,
    sell_price: 1610,
    down_payment: 0,
    installments: 15,
    installment_frequency: 'Mensal',
    payment_method: 'PIX',
    sale_date: '2026-11-21',
    first_installment_date: '2026-12-21',
  };

  // Verificar diretamente os valores gerados por getCalculatedInstallments
  const calculated = getCalculatedInstallments(saleJulia);
  assert(calculated.length === 15, 'getCalculatedInstallments deve retornar 15 parcelas');
  for (let i = 0; i < 15; i++) {
    const inst = calculated[i];
    const expected = i < 10 ? 107.33 : 107.34;
    assert(
      inst.index === i + 1 && inst.expectedAmount === expected,
      `Parcela ${i + 1}: esperado R$ ${expected.toFixed(2)}, obtido R$ ${inst.expectedAmount.toFixed(2)}`
    );
  }
  const calcCount10733 = calculated.filter((inst) => inst.expectedAmount === 107.33).length;
  const calcCount10734 = calculated.filter((inst) => inst.expectedAmount === 107.34).length;
  const calcSumCents = calculated.reduce((sum, inst) => sum + toCents(inst.expectedAmount), 0);
  assert(calcCount10733 === 10, `Esperado exatamente 10 parcelas de 107.33, obtido ${calcCount10733}`);
  assert(calcCount10734 === 5, `Esperado exatamente 5 parcelas de 107.34, obtido ${calcCount10734}`);
  assert(calcSumCents === 161000 && fromCents(calcSumCents) === 1610, `Soma deve ser exata (161000 centavos), obtido ${calcSumCents}`);

  const bundle = buildPromissoryBundle({
    sale: saleJulia,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment' },
  });

  assert(bundle.notes.length === 15, 'Deve gerar 15 notas promissórias');
  const count10733 = bundle.notes.filter((n) => n.amount === 107.33).length;
  const count10734 = bundle.notes.filter((n) => n.amount === 107.34).length;
  assert(count10733 === 10 && count10734 === 5, `Notas promissórias: esperado 10x 107.33 e 5x 107.34, obtido ${count10733} e ${count10734}`);
  const exactTotalCents = bundle.notes.reduce((sum, n) => sum + toCents(n.amount), 0);
  assert(exactTotalCents === 161000, `Soma das 15 notas deve ser 161000 centavos, obtido ${exactTotalCents}`);
  assert(bundle.totalPendingDebt === 1610, `totalPendingDebt deve ser 1610, obtido ${bundle.totalPendingDebt}`);

  const summary = getInstallmentScheduleSummary(1610, 15);
  assert(summary.groups.length === 2, 'Resumo deve conter 2 faixas');
  assert(summary.groups[0].count === 10 && summary.groups[0].amount === 107.33, 'Grupo 1 deve ser 10x 107.33');
  assert(summary.groups[1].count === 5 && summary.groups[1].amount === 107.34, 'Grupo 2 deve ser 5x 107.34');
});

test('5. Conciliação exata de centavos em divisões quebradas (R$ 100/3, R$ 1.950/7 e pagamento parcial)', () => {
  const sale100 = {
    id: 'sale-round-100',
    client_id: baseClient.id,
    sell_price: 100,
    down_payment: 0,
    installments: 3,
    installment_frequency: 'Mensal',
    payment_method: 'PIX',
    sale_date: '2026-11-01',
    first_installment_date: '2026-12-01',
  };
  const b100 = buildPromissoryBundle({
    sale: sale100,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment' },
  });
  const sum100Cents = b100.notes.reduce((s, n) => s + toCents(n.amount), 0);
  assert(sum100Cents === 10000, `Soma deve ser 10000 centavos, obtido ${sum100Cents}`);
  assert(b100.notes[0].amount === 33.33 && b100.notes[2].amount === 33.34, 'Distribuição 2x 33.33 + 1x 33.34');

  const sale1950 = {
    id: 'sale-round-1950',
    client_id: baseClient.id,
    sell_price: 2250,
    down_payment: 300,
    installments: 7,
    installment_frequency: 'Quinzenal',
    payment_method: 'PIX',
    sale_date: '2026-11-01',
    first_installment_date: '2026-11-16',
  };
  const b1950 = buildPromissoryBundle({
    sale: sale1950,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment' },
  });
  assert(b1950.notes.length === 7, 'Deve gerar 7 notas');
  const sum1950Cents = b1950.notes.reduce((s, n) => s + toCents(n.amount), 0);
  assert(sum1950Cents === 195000, `Soma deve ser exatamente 195000 centavos, obtido ${sum1950Cents}`);

  // Simular pagamento parcial com centavos ímpares (ex: pagou R$ 100,01 na 1ª de 7x de R$ 1.950,00)
  const partialSchedule = getCalculatedInstallments(sale1950, { 1: 100.01 });
  const totalScheduledCents = partialSchedule.reduce((s, inst) => s + toCents(inst.expectedAmount), 0);
  assert(totalScheduledCents === 195000, `Reconciliação parcial deve somar 195000, obtido ${totalScheduledCents}`);

  const uniqueIds = new Set(b1950.notes.map((n) => n.id));
  assert(uniqueIds.size === 7, 'Todos os IDs das notas devem ser únicos');
});

test('6. Vencimentos (Semanal 7d, Quinzenal 15d, Mensal calendário, 28/29/30/31 dias e 1ª parcela padrão)', () => {
  // Padrão da 1ª parcela quando nova venda é aberta
  assert(
    getDefaultFirstInstallmentDate('2026-11-21', 'Semanal') === '2026-11-28',
    'Semanal deve sugerir +7 dias para 1ª parcela'
  );
  assert(
    getDefaultFirstInstallmentDate('2026-11-21', 'Quinzenal') === '2026-12-06',
    'Quinzenal deve sugerir +15 dias para 1ª parcela'
  );
  assert(
    getDefaultFirstInstallmentDate('2026-11-21', 'Mensal') === '2026-12-21',
    'Mensal deve sugerir +1 mês para 1ª parcela'
  );

  // Venda sem first_installment_date não pode vencer no mesmo dia da emissão
  const autoMensalSale = {
    sale_date: '2026-11-21',
    installment_frequency: 'Mensal',
  };
  assert(
    format(getInstallmentDate(autoMensalSale, 1), 'yyyy-MM-dd') === '2026-12-21',
    'Sem first_installment_date, 1ª parcela Mensal deve vencer 1 mês após a venda'
  );

  // Semanal +7d
  const weeklySale = {
    sale_date: '2026-11-21',
    first_installment_date: '2026-11-28',
    installment_frequency: 'Semanal',
  };
  assert(format(getInstallmentDate(weeklySale, 1), 'yyyy-MM-dd') === '2026-11-28', 'Semanal P1');
  assert(format(getInstallmentDate(weeklySale, 2), 'yyyy-MM-dd') === '2026-12-05', 'Semanal P2');
  assert(format(getInstallmentDate(weeklySale, 3), 'yyyy-MM-dd') === '2026-12-12', 'Semanal P3');

  // Quinzenal +15d
  const biweeklySale = {
    sale_date: '2026-11-01',
    first_installment_date: '2026-11-16',
    installment_frequency: 'Quinzenal',
  };
  assert(format(getInstallmentDate(biweeklySale, 1), 'yyyy-MM-dd') === '2026-11-16', 'Quinzenal P1');
  assert(format(getInstallmentDate(biweeklySale, 2), 'yyyy-MM-dd') === '2026-12-01', 'Quinzenal P2');
  assert(format(getInstallmentDate(biweeklySale, 3), 'yyyy-MM-dd') === '2026-12-16', 'Quinzenal P3');

  // Virada de mês com dias 28, 29 (ano bissexto), 30 e 31 sem drift cumulativo
  const leapYear31Sale = {
    sale_date: '2024-01-31',
    first_installment_date: '2024-01-31',
    installment_frequency: 'Mensal',
  };
  assert(format(getInstallmentDate(leapYear31Sale, 1), 'yyyy-MM-dd') === '2024-01-31', 'Dia 31 jan');
  assert(format(getInstallmentDate(leapYear31Sale, 2), 'yyyy-MM-dd') === '2024-02-29', 'Ano bissexto 29 fev');
  assert(format(getInstallmentDate(leapYear31Sale, 3), 'yyyy-MM-dd') === '2024-03-31', 'Retorna ao dia 31 mar');
  assert(format(getInstallmentDate(leapYear31Sale, 4), 'yyyy-MM-dd') === '2024-04-30', 'Mês 30 dias abr');

  const nonLeap31Sale = {
    sale_date: '2026-01-31',
    first_installment_date: '2026-01-31',
    installment_frequency: 'Mensal',
  };
  assert(format(getInstallmentDate(nonLeap31Sale, 2), 'yyyy-MM-dd') === '2026-02-28', 'Fev 28 dias');
  assert(format(getInstallmentDate(nonLeap31Sale, 3), 'yyyy-MM-dd') === '2026-03-31', 'Mar 31 dias');
});

test('7. Texto jurídico central limpo (parcelada e nota única) + remoção de IP do PDF comercial', () => {
  const sale = {
    id: '4A9F21B0-0000-0000-0000-000000000001',
    warranty_term_id: 'GS-4A9F21',
    client_id: baseClient.id,
    sell_price: 1610,
    down_payment: 0,
    installments: 15,
    installment_frequency: 'Mensal',
    payment_method: 'PIX',
    sale_date: '2026-11-21',
    first_installment_date: '2026-12-21',
  };
  const bundle = buildPromissoryBundle({
    sale,
    client: baseClient,
    singleProduct: baseProduct,
    fiscalConfig: { business_name: 'GODSHOP', city: 'Belo Horizonte', state: 'MG' },
    config: { mode: 'per_installment' },
  });

  const centralText = formatPromissoryCentralText(bundle.notes[0]);
  assert(centralText.includes('21/12/2026'), 'Texto central deve citar vencimento da parcela');
  assert(centralText.includes('01/15'), 'Texto central deve citar número da parcela 01/15');
  assert(centralText.includes('Venda #4A9F21B0'), 'Texto central deve referenciar código da venda');
  assert(centralText.includes('GODSHOP'), 'Texto central deve mencionar credor');

  const record = createFormalizationRecord({
    bundle,
    sale,
    client: baseClient,
    signerName: baseClient.name,
    signatureData: 'data:image/png;base64,SIG_TEST',
    signedAt: '2026-11-21T14:00:00Z',
    signedIp: '187.55.12.99',
    expressConsentConfirmed: true,
  });

  // IP deve permanecer salvo internamente para auditoria
  assert(record.signedIp === '187.55.12.99', 'IP deve continuar salvo internamente no registro de formalização');

  // Mas NÃO deve aparecer no documento comercial / PDF renderizado
  const html = renderToStaticMarkup(
    React.createElement(SinglePromissoryCard, {
      note: bundle.notes[0],
      signatureData: record.signatureData,
      signerName: record.signerName,
      signedAt: record.signedAt,
      signedIp: record.signedIp,
      integrityStatus: 'formalized_valid',
      formalization: record,
      bundleHash: bundle.documentHash,
      showIndividualActions: false,
    })
  );
  assert(!html.includes('187.55.12.99'), 'PDF/Documento comercial não deve expor IP do cliente');
  assert(!html.includes('IP:'), 'Rótulo "IP:" não deve aparecer no rodapé comercial da nota');
  assert(html.includes('Confirmação Expressa Registrada'), 'Rodapé deve preservar confirmação expressa');
  assert(html.includes('Hash SHA-256'), 'Rodapé deve preservar hash SHA-256');
  assert(html.includes('parcela <strong>01/15</strong>'), 'Card renderizado deve exibir novo texto formal');
});

test('8. Modalidade A (Nota Única) e reutilização de dados de cliente, credor e equipamento', () => {
  const saleSingle = {
    id: 'sale-single-01',
    warranty_term_id: 'GS-2026-SNGL',
    client_id: baseClient.id,
    sell_price: 5000,
    down_payment: 1000,
    installments: 4,
    installment_frequency: 'Semanal',
    payment_method: 'PIX',
    sale_date: '2026-11-10',
    first_installment_date: '2026-11-17',
  };
  const bundle = buildPromissoryBundle({
    sale: saleSingle,
    client: baseClient,
    singleProduct: baseProduct,
    fiscalConfig: { business_name: 'GODSHOP LTDA', cnpj: '12.345.678/0001-99', city: 'Belo Horizonte', state: 'MG' },
    config: { mode: 'single' },
  });
  assert(bundle.notes.length === 1, 'Modalidade única gera 1 nota');
  const note = bundle.notes[0];
  assert(note.isSingleNote === true, 'Deve ser marcada como nota única');
  assert(note.amount === 4000, 'Valor deve ser o saldo parcelado de R$ 4.000,00');
  assert(note.debtor.name === baseClient.name && note.debtor.cpf === baseClient.cpf, 'Deve reutilizar dados do comprador');
  assert(note.debtor.address.includes('Rua das Flores'), 'Deve reutilizar endereço do comprador');
  assert(note.creditor.document === '12.345.678/0001-99', 'Deve reutilizar CNPJ da configuração fiscal');
  assert(note.productSummary.items[0].identifier === '356987112233445', 'Deve incluir IMEI do produto');
  const singleText = formatPromissoryCentralText(note);
  assert(singleText.includes('quantia total de'), 'Nota única deve citar quantia total sem parcela avulsa');
});

test('9. Exclusão de parcelas já quitadas por padrão e inclusão opcional', () => {
  const partialPaidSale = {
    id: 'sale-partial-01',
    client_id: baseClient.id,
    sell_price: 3000,
    down_payment: 0,
    installments: 3,
    installment_frequency: 'Mensal',
    installments_paid: 1,
    payment_method: 'PIX',
    sale_date: '2026-10-01',
    first_installment_date: '2026-11-01',
  };
  const pendingOnly = buildPromissoryBundle({
    sale: partialPaidSale,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment', includePaidInstallments: false },
  });
  assert(pendingOnly.notes.length === 2, 'Sem includePaidInstallments, deve gerar apenas as 2 pendentes');
  assert(pendingOnly.totalPendingDebt === 2000, 'Saldo das notas pendentes deve ser 2000');

  const withPaid = buildPromissoryBundle({
    sale: partialPaidSale,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment', includePaidInstallments: true },
  });
  assert(withPaid.notes.length === 3, 'Com includePaidInstallments, deve listar todas as 3');
});

test('10. Assinatura única + confirmação expressa + Hash SHA-256 + proteção contra alteração pós-assinatura', () => {
  const sale = {
    id: 'sale-sign-integrity-01',
    warranty_term_id: 'GS-2026-INT1',
    client_id: baseClient.id,
    sell_price: 3600,
    down_payment: 600,
    installments: 3,
    installment_frequency: 'Mensal',
    payment_method: 'PIX',
    sale_date: '2026-11-01',
    first_installment_date: '2026-12-01',
    document_version: 1,
  };

  const bundleV1 = buildPromissoryBundle({
    sale,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment' },
  });

  assert(bundleV1.documentHash.length === 64, 'Hash SHA-256 deve ter 64 caracteres hex');
  assert(sha256Sync(bundleV1.canonicalPayload) === bundleV1.documentHash, 'Hash deve ser reproduzível');

  const recordV1 = createFormalizationRecord({
    bundle: bundleV1,
    sale,
    client: baseClient,
    signerName: baseClient.name,
    signatureData: 'data:image/png;base64,FAKE_SIG_V1',
    signedAt: '2026-11-01T15:30:00Z',
    signedIp: '177.10.20.30',
    expressConsentConfirmed: true,
    expressConsentText: EXPRESS_CONSENT_TEXT,
  });

  assert(recordV1.warrantyTermId === 'GS-2026-INT1', 'Registro deve vincular Termo');
  assert(recordV1.promissoryNoteIds.length === 3, 'Registro deve vincular 3 Notas Promissórias');
  assert(recordV1.expressConsent?.confirmed === true, 'Confirmação expressa deve estar registrada');

  const signedSale = {
    ...sale,
    signature_data: 'data:image/png;base64,FAKE_SIG_V1',
    signed_at: '2026-11-01T15:30:00Z',
    formalization_snapshot: recordV1,
  };
  const integrityOk = checkFormalizationIntegrity(signedSale, bundleV1, recordV1, true);
  assert(integrityOk.status === 'formalized_valid', 'Integridade deve ser válida antes de alterações');

  const tamperedSale = {
    ...signedSale,
    sell_price: 4200,
    installments: 4,
  };
  const tamperedBundle = buildPromissoryBundle({
    sale: tamperedSale,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment' },
  });
  const integrityBroken = checkFormalizationIntegrity(tamperedSale, tamperedBundle, recordV1, true);
  assert(
    integrityBroken.status === 'modified_after_signature',
    `Deve detectar alteração após assinatura, obtido ${integrityBroken.status}`
  );
  assert(integrityBroken.mismatchFields.includes('Valor total da venda'), 'Deve apontar valor alterado');
  assert(integrityBroken.mismatchFields.includes('Quantidade de parcelas'), 'Deve apontar parcelas alteradas');
  assert(recordV1.financialSnapshot.sellPrice === 3600, 'Snapshot v1 deve permanecer imutável com valor original');

  const supersededV1 = { ...recordV1, status: 'superseded' as const };
  const saleV2 = {
    ...tamperedSale,
    document_version: 2,
    signature_data: null,
    signed_at: null,
    formalization_snapshot: supersededV1,
    formalization_history: [supersededV1],
  };
  const bundleV2 = buildPromissoryBundle({
    sale: saleV2,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment' },
  });
  const integrityV2 = checkFormalizationIntegrity(saleV2, bundleV2, supersededV1, false);
  assert(integrityV2.status === 'unsigned', 'Versão v2 deve aguardar nova assinatura');
  assert(bundleV2.version === 2, 'Bundle v2 deve ter versão 2');
});

test('11. Compatibilidade com venda legada assinada sem snapshot formalizado', () => {
  const legacySale = {
    id: 'sale-legacy-01',
    client_id: baseClient.id,
    sell_price: 2400,
    down_payment: 0,
    installments: 2,
    payment_method: 'PIX',
    sale_date: '2026-08-10',
    signature_data: 'data:image/png;base64,LEGACY_SIG',
    signed_at: '2026-08-10T10:00:00Z',
  };
  const bundle = buildPromissoryBundle({
    sale: legacySale,
    client: baseClient,
    singleProduct: baseProduct,
  });
  const integrity = checkFormalizationIntegrity(legacySale, bundle, null, true);
  assert(integrity.status === 'legacy_signed', `Esperado legacy_signed, obtido ${integrity.status}`);
});

test('12. Validação de inconsistências financeiras (entrada > venda, venda <= 0, centavos)', () => {
  const invalidDown = evaluateSalePromissoryEligibility({
    sell_price: 1000,
    down_payment: 1200,
    installments: 3,
    payment_method: 'PIX',
  });
  assert(invalidDown.eligible === false && invalidDown.validationErrors.length > 0, 'Entrada maior que total deve falhar');

  const invalidTotal = evaluateSalePromissoryEligibility({
    sell_price: 0,
    down_payment: 0,
    installments: 2,
    payment_method: 'PIX',
  });
  assert(invalidTotal.eligible === false && invalidTotal.validationErrors.length > 0, 'Valor total <= 0 deve falhar');

  assert(fromCents(toCents(1610.05)) === 1610.05, 'Conversão ida/volta de centavos sem erro de ponto flutuante');
});

test('13. Fusão de sincronização (mergeFinancialSaleData) preserva versão, snapshot e histórico', () => {
  const local = {
    id: 'sale-merge-01',
    sell_price: 3000,
    installments: 3,
    document_version: 2,
    promissory_config: { mode: 'single' },
    formalization_snapshot: { formalizationId: 'F2', version: 2, documentHash: 'h2', status: 'active' },
    formalization_history: [{ formalizationId: 'F1', version: 1, documentHash: 'h1', status: 'superseded' }],
  };
  const remote = {
    id: 'sale-merge-01',
    sell_price: 3000,
    installments: 3,
    document_version: 1,
    formalization_history: [{ formalizationId: 'F1', version: 1, documentHash: 'h1', status: 'superseded' }],
  };
  const merged = mergeFinancialSaleData(local, remote);
  assert(merged.document_version === 2, 'Deve manter maior document_version');
  assert(merged.formalization_snapshot.formalizationId === 'F2', 'Deve manter snapshot v2');
  assert(merged.formalization_history.length === 1, 'Deve deduplicar histórico igual');
  assert(merged.promissory_config.mode === 'single', 'Deve preservar promissory_config');
});

test('14. Vínculo Gerenciar Parcelas -> Nota Promissória marca parcela quitada como Quitada e Paga', () => {
  const sale = {
    id: 'sale-quit-link-01',
    warranty_term_id: 'GS-QUIT01',
    client_id: baseClient.id,
    sell_price: 1610,
    down_payment: 0,
    installments: 15,
    installment_frequency: 'Mensal',
    payment_method: 'PIX',
    sale_date: '2026-11-21',
    first_installment_date: '2026-12-21',
    document_version: 1,
  };

  const bundleSigned = buildPromissoryBundle({
    sale,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment' },
  });
  const record = createFormalizationRecord({
    bundle: bundleSigned,
    sale,
    client: baseClient,
    signerName: baseClient.name,
    signatureData: 'data:image/png;base64,SIG_LINK',
    signedAt: '2026-11-21T15:00:00Z',
    signedIp: '177.1.2.3',
    expressConsentConfirmed: true,
  });

  // Simular quitação da 1ª parcela em Gerenciar Parcelas (R$ 107,33)
  const saleAfterParcel1 = {
    ...sale,
    installments_paid: 1,
    custom_payments: JSON.stringify({ 1: 107.33 }),
    formalization_snapshot: record,
  };
  const liveAfter1 = buildPromissoryBundle({
    sale: saleAfterParcel1,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'per_installment', includePaidInstallments: true },
  });
  const integrity1 = checkFormalizationIntegrity(saleAfterParcel1, liveAfter1, record, true);
  assert(
    integrity1.status === 'formalized_valid',
    `Quitar parcela pelo valor exato deve manter integridade formalized_valid, obtido ${integrity1.status}`
  );
  assert(liveAfter1.totalPendingDebt === 1502.67, `Saldo pendente após P1 deve ser 1502.67, obtido ${liveAfter1.totalPendingDebt}`);

  const syncedSnapshot = syncBundleWithSalePayments(record.bundleSnapshot!, saleAfterParcel1);
  assert(syncedSnapshot.notes[0].isPaid === true && syncedSnapshot.notes[0].status === 'fully_paid', 'Nota 01 deve ficar quitada e paga');
  assert(syncedSnapshot.notes[0].paidAmount === 107.33, 'Nota 01 deve registrar paidAmount = 107.33');
  assert(syncedSnapshot.notes[1].isPaid === false && syncedSnapshot.notes[1].status === 'pending', 'Nota 02 deve permanecer pendente');
  assert(syncedSnapshot.totalPendingDebt === 1502.67, 'Snapshot sincronizado deve refletir saldo pendente R$ 1.502,67');

  const htmlPaidNote = renderToStaticMarkup(
    React.createElement(SinglePromissoryCard, {
      note: syncedSnapshot.notes[0],
      signatureData: record.signatureData,
      signerName: record.signerName,
      signedAt: record.signedAt,
      integrityStatus: 'formalized_valid',
      formalization: record,
      bundleHash: syncedSnapshot.documentHash,
      showIndividualActions: true,
    })
  );
  assert(htmlPaidNote.includes('Quitada e Paga'), 'Cartão da nota quitada deve exibir selo Quitada e Paga');
  assert(htmlPaidNote.includes('Parcela Quitada e Paga'), 'Cartão deve exibir confirmação Parcela Quitada e Paga');
  assert(htmlPaidNote.includes('Título Quitado e Pago'), 'Bloco de validação deve exibir Título Quitado e Pago');

  // Simular quitação integral de todas as 15 parcelas e testar também Nota Única
  const saleAllPaid = { ...sale, installments_paid: 15, custom_payments: undefined };
  const syncedAllPaid = syncBundleWithSalePayments(record.bundleSnapshot!, saleAllPaid);
  assert(syncedAllPaid.notes.every((n) => n.isPaid && n.status === 'fully_paid'), 'Todas as 15 notas devem ficar quitadas e pagas');
  assert(syncedAllPaid.totalPendingDebt === 0, 'Saldo pendente deve zerar quando todas forem quitadas');

  const singleBundle = buildPromissoryBundle({
    sale,
    client: baseClient,
    singleProduct: baseProduct,
    config: { mode: 'single' },
  });
  const syncedSinglePaid = syncBundleWithSalePayments(singleBundle, saleAllPaid);
  assert(syncedSinglePaid.notes[0].isPaid === true && syncedSinglePaid.notes[0].status === 'fully_paid', 'Nota Única também deve marcar Quitada e Paga ao quitar todas as parcelas');
});

console.log(`\n===========================================================`);
console.log(`  RESULTADO FINAL: ${passed}/${totalTests} TESTES PASSARAM COM SUCESSO`);
console.log(`===========================================================`);
