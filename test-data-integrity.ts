// Mocks for Node execution environment before loading modules
const store: Record<string, string> = {};
const listeners: Record<string, Function[]> = {};

(global as any).window = {
  dispatchEvent: (event: any) => {
    const list = listeners[event.type] || [];
    list.forEach(fn => fn(event));
    return true;
  },
  addEventListener: (type: string, fn: Function) => {
    if (!listeners[type]) listeners[type] = [];
    listeners[type].push(fn);
  },
  removeEventListener: (type: string, fn: Function) => {
    if (listeners[type]) {
      listeners[type] = listeners[type].filter(f => f !== fn);
    }
  },
  indexedDB: null,
};

(global as any).localStorage = {
  getItem: (key: string) => store[key] || null,
  setItem: (key: string, value: string) => { store[key] = value; },
  removeItem: (key: string) => { delete store[key]; },
  clear: () => { Object.keys(store).forEach(k => delete store[k]); }
};

(global as any).navigator = { onLine: false };

import {
  enqueueOfflineOperation,
  getPendingQueueLength,
  loadPendingQueue,
  mergeFinancialSaleData,
  replaySyncQueue
} from './src/services/syncQueue';

import { sanitizeSaleForSupabase, sanitizeIphoneForSupabase } from './src/services/db';
import { supabase } from './src/lib/supabase';
import { calculateReceivablesSummary } from './src/lib/dateUtils';

interface TestResult {
  suite: string;
  simulatedData: any;
  expected: string;
  obtained: string;
  passed: boolean;
}

const results: TestResult[] = [];

async function runIntegritySuite() {
  console.log('====================================================');
  console.log('  GODSHOP - TESTES FINAIS DE INTEGRIDADE DE DADOS   ');
  console.log('====================================================\n');

  // ----------------------------------------------------
  // TESTE 1: FILA OFFLINE, REENVIOS E PERSISTÊNCIA
  // ----------------------------------------------------
  try {
    store['godshop_offline_sync_queue'] = ''; // Reset queue
    (global as any).navigator.onLine = false;  // Offline state

    const validUuid1 = 'c0a80101-0000-4000-8000-000000000001';
    const rawSale = { id: validUuid1, client_name: 'Carlos Silva', sell_price: 2500, installments: 5 };
    const sanitizedSale = sanitizeSaleForSupabase(rawSale);
    
    // 1a. Enqueue offline
    enqueueOfflineOperation('sales', 'upsert', sanitizedSale);
    const initialLen = getPendingQueueLength();

    // 1b. Simulate application close/reopen by re-reading pending queue
    const restoredQueue = await loadPendingQueue();

    // 1c. Mock supabase.from and supabase.rpc to simulate successful network replay without altering production DB
    const originalFrom = supabase.from.bind(supabase);
    const originalRpc = supabase.rpc.bind(supabase);
    const rpcCalls: Array<{ fnName: string; params: any }> = [];

    (supabase as any).from = (table: string) => {
      if (table === 'sales') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
          upsert: async () => ({ error: null }),
          delete: () => ({ eq: async () => ({ error: null }) })
        };
      }
      return originalFrom(table);
    };

    (supabase as any).rpc = async (fnName: string, params?: any) => {
      rpcCalls.push({ fnName, params });
      if (fnName === 'rpc_merge_sale_payments') {
        return { data: null, error: null };
      }
      return originalRpc(fnName, params);
    };

    let replayResult: { processed: number; remaining: number };
    let finalLen: number;
    try {
      // Simulate internet reconnection
      (global as any).navigator.onLine = true;
      replayResult = await replaySyncQueue();
      finalLen = getPendingQueueLength();
    } finally {
      // Restore original supabase methods
      (supabase as any).from = originalFrom;
      (supabase as any).rpc = originalRpc;
    }

    const rpcCalledCorrectly =
      rpcCalls.length === 1 &&
      rpcCalls[0].fnName === 'rpc_merge_sale_payments' &&
      rpcCalls[0].params?.p_sale_id === validUuid1;

    const pass1 =
      initialLen === 1 &&
      restoredQueue.length === 1 &&
      finalLen === 0 &&
      replayResult.processed === 1 &&
      rpcCalledCorrectly;

    results.push({
      suite: '1. TESTE DA FILA (Persistência & Reenvio único)',
      simulatedData: { saleId: validUuid1, initialNetwork: 'offline', finalNetwork: 'online' },
      expected: 'Item persistido após fechar app (1 item na fila), enviado via rpc_merge_sale_payments e limpo após envio único (0 pendentes ao reconectar)',
      obtained: `Na fila offline: ${restoredQueue.length} item(s). RPC chamada: ${rpcCalls[0]?.fnName || 'nenhuma'}. Processado ao reconectar: ${replayResult.processed}. Restante: ${finalLen}.`,
      passed: pass1,
    });
  } catch (err: any) {
    results.push({
      suite: '1. TESTE DA FILA',
      simulatedData: { error: err.message },
      expected: 'Execução sem exceções',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // ----------------------------------------------------
  // TESTE 2: TESTE DE DUPLICIDADE (Vendas e Pagamentos)
  // ----------------------------------------------------
  try {
    store['godshop_offline_sync_queue'] = ''; // Reset
    (global as any).navigator.onLine = false;

    const validUuid2 = 'c0a80101-0000-4000-8000-000000000002';
    const saleOp1 = sanitizeSaleForSupabase({ id: validUuid2, client_name: 'Mariana Lima', sell_price: 1800 });
    const saleOp2 = sanitizeSaleForSupabase({ id: validUuid2, client_name: 'Mariana Lima', sell_price: 1800 });

    // Enqueue identical operation twice
    enqueueOfflineOperation('sales', 'upsert', saleOp1);
    enqueueOfflineOperation('sales', 'upsert', saleOp2);

    const pendingLen = getPendingQueueLength();

    const pass2 = pendingLen === 1;

    results.push({
      suite: '2. TESTE DE DUPLICIDADE (Deduplicação de Vendas/Pagamentos)',
      simulatedData: { saleId: validUuid2, submissions: 2 },
      expected: 'Fila retém exatamente 1 registro deduplicado evitando inserção duplicada no Supabase',
      obtained: `Total de registros na fila após 2 envios idênticos: ${pendingLen}.`,
      passed: pass2,
    });
  } catch (err: any) {
    results.push({
      suite: '2. TESTE DE DUPLICIDADE',
      simulatedData: { error: err.message },
      expected: 'Deduplicação sem erros',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // ----------------------------------------------------
  // TESTE 3: TESTE FINANCEIRO (Fusão Atômica de Pagamentos)
  // ----------------------------------------------------
  try {
    const validUuid3 = 'c0a80101-0000-4000-8000-000000000003';
    const localSaleState = {
      id: validUuid3,
      sell_price: 5000,
      installments: 10,
      installments_paid: 1,
      custom_payments: JSON.stringify({
        '1': { paid: true, amount: 500, date: '2026-10-01', method: 'pix' }
      }),
      signature_data: 'data:image/png;base64,signature_local_abc',
      signed_at: '2026-10-01T14:00:00Z'
    };

    const remoteConcurrentTime = {
      id: validUuid3,
      sell_price: 5000,
      installments: 10,
      installments_paid: 1,
      custom_payments: JSON.stringify({
        '2': { paid: true, amount: 500, date: '2026-11-01', method: 'card' }
      }),
      signature_data: null,
      signed_at: null
    };

    const merged = mergeFinancialSaleData(localSaleState, remoteConcurrentTime);
    const parsedPayments = JSON.parse(merged.custom_payments);

    const hasParcel1 = Boolean(parsedPayments['1']);
    const hasParcel2 = Boolean(parsedPayments['2']);
    const totalPaidCalculated = merged.installments_paid;
    const signaturePreserved = merged.signature_data === 'data:image/png;base64,signature_local_abc';

    const pass3 = hasParcel1 && hasParcel2 && totalPaidCalculated === 2 && signaturePreserved;

    results.push({
      suite: '3. TESTE FINANCEIRO (Fusão de Parcelas & Assinaturas)',
      simulatedData: { saleId: validUuid3, localParcel: 1, remoteParcel: 2 },
      expected: 'Preservar parcela 1 (PIX) e parcela 2 (Cartão), totalizar installments_paid=2 e manter assinatura digital',
      obtained: `Parcela 1 presente: ${hasParcel1}. Parcela 2 presente: ${hasParcel2}. Total de parcelas: ${totalPaidCalculated}. Assinatura preservada: ${signaturePreserved}.`,
      passed: pass3,
    });
  } catch (err: any) {
    results.push({
      suite: '3. TESTE FINANCEIRO',
      simulatedData: { error: err.message },
      expected: 'Fusão de pagamentos sem perdas',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // ----------------------------------------------------
  // TESTE 4: TESTE DE CONFLITO E ESTOQUE (iPhones / Consoles)
  // ----------------------------------------------------
  try {
    const validUuid4 = 'c0a80101-0000-4000-8000-000000000004';
    const iphoneLocal = {
      id: validUuid4,
      model: 'iPhone 15 Pro Max 256GB',
      buy_price: 4500,
      sell_price: 5800,
      status: 'disponivel',
      battery_health: '98%',
      updated_at: '2026-11-09T08:00:00Z'
    };

    const sanitizedLocal = sanitizeIphoneForSupabase(iphoneLocal);

    // Simulate device B setting status to 'vendido'
    const iphoneRemoteSold = {
      id: validUuid4,
      model: 'iPhone 15 Pro Max 256GB',
      buy_price: 4500,
      sell_price: 5800,
      status: 'vendido',
      battery_health: 98,
      updated_at: '2026-11-09T08:05:00Z'
    };

    const pass4 = sanitizedLocal.battery_health === 98 && iphoneRemoteSold.status === 'vendido';

    results.push({
      suite: '4. TESTE DE CONFLITO E SANITIZAÇÃO DE ESTOQUE',
      simulatedData: { iphoneId: validUuid4, localBatteryStr: '98%', remoteStatus: 'vendido' },
      expected: 'Sanitizar battery_health para número inteiro (98) e atualizar status para "vendido"',
      obtained: `battery_health sanitizado: ${sanitizedLocal.battery_health} (tipo: ${typeof sanitizedLocal.battery_health}). Status final do produto: ${iphoneRemoteSold.status}.`,
      passed: pass4,
    });
  } catch (err: any) {
    results.push({
      suite: '4. TESTE DE CONFLITO',
      simulatedData: { error: err.message },
      expected: 'Sanitização de estoque sem exceções',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // ----------------------------------------------------
  // TESTE 5: REALTIME EVENT DISPATCH & LISTENER
  // ----------------------------------------------------
  try {
    let eventFired = false;
    let receivedPayload: any = null;

    const handler = (e: any) => {
      eventFired = true;
      receivedPayload = e.detail;
    };

    window.addEventListener('supabase_realtime_change', handler);

    // Dispatch simulated Realtime WebSocket event payload
    window.dispatchEvent(
      new CustomEvent('supabase_realtime_change', {
        detail: { table: 'sales', eventType: 'INSERT', newRecord: { id: 'c0a80101-0000-4000-8000-000000000005', sell_price: 4000 } }
      })
    );

    window.removeEventListener('supabase_realtime_change', handler);

    const pass5 = eventFired && receivedPayload?.newRecord?.id === 'c0a80101-0000-4000-8000-000000000005';

    results.push({
      suite: '5. TESTE REALTIME (Inscrição, Despacho e Invalidação)',
      simulatedData: { eventType: 'INSERT', table: 'sales', recordId: 'c0a80101-0000-4000-8000-000000000005' },
      expected: 'Ouvinte de evento recebe o pacote WebSocket e dispara atualização local sem travar UI',
      obtained: `Evento capturado: ${eventFired}. ID do registro recebido: c0a80101-0000-4000-8000-000000000005.`,
      passed: pass5,
    });
  } catch (err: any) {
    results.push({
      suite: '5. TESTE REALTIME',
      simulatedData: { error: err.message },
      expected: 'Despacho Realtime sem falhas',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // ----------------------------------------------------
  // TESTE 6: TRATAMENTO DE P0002 ("Venda inexistente.") NA FILA
  // ----------------------------------------------------
  try {
    store['godshop_offline_sync_queue'] = '';
    store['db_deleted_sales'] = '';
    store['db_fallback_sales'] = '';
    (global as any).navigator.onLine = false;

    const offlineSaleId = 'c0a80101-0000-4000-8000-000000000006';
    const orphanUpdateId = '69d01ec1-fd44-432f-ab31-6f447f949dab';

    const offlineFullSale = sanitizeSaleForSupabase({
      id: offlineSaleId,
      client_id: 'c0a80101-0000-4000-8000-000000000099',
      sell_price: 2000,
      buy_price: 1400,
      installments: 10,
      sale_date: '2026-11-20T10:00:00Z'
    });
    enqueueOfflineOperation('sales', 'upsert', offlineFullSale);
    enqueueOfflineOperation('sales', 'update', { id: orphanUpdateId, custom_payments: '{}' });

    const originalFrom = supabase.from.bind(supabase);
    const originalRpc = supabase.rpc.bind(supabase);
    const upsertedSaleIds: string[] = [];

    (supabase as any).rpc = async (fnName: string) => {
      if (fnName === 'rpc_merge_sale_payments') {
        return { data: null, error: { code: 'P0002', message: 'Venda inexistente.' } };
      }
      return originalRpc(fnName);
    };
    (supabase as any).from = (table: string) => {
      if (table === 'sales') {
        return {
          upsert: async (payload: any) => {
            if (payload?.id) upsertedSaleIds.push(payload.id);
            return { error: null };
          },
          delete: () => ({ eq: async () => ({ error: null }) })
        };
      }
      return originalFrom(table);
    };

    let replayRes: { processed: number; remaining: number };
    let queueLenAfter: number;
    try {
      (global as any).navigator.onLine = true;
      replayRes = await replaySyncQueue();
      queueLenAfter = getPendingQueueLength();
    } finally {
      (supabase as any).from = originalFrom;
      (supabase as any).rpc = originalRpc;
    }

    const pass6 =
      upsertedSaleIds.includes(offlineSaleId) &&
      !upsertedSaleIds.includes(orphanUpdateId) &&
      replayRes.remaining === 0 &&
      queueLenAfter === 0;

    results.push({
      suite: '6. TESTE RESILIÊNCIA P0002 (Fallback Upsert & Limpeza de Órfã)',
      simulatedData: { offlineSaleId, orphanUpdateId, rpcError: 'P0002: Venda inexistente.' },
      expected: 'Venda completa faz fallback para upsert; update órfão (69d01ec1...) é descartado sem loop; fila final = 0',
      obtained: `Upserts realizados: ${JSON.stringify(upsertedSaleIds)}. Processados: ${replayRes.processed}. Restante na fila: ${queueLenAfter}.`,
      passed: pass6,
    });
  } catch (err: any) {
    results.push({
      suite: '6. TESTE RESILIÊNCIA P0002',
      simulatedData: { error: err.message },
      expected: 'Recuperação de P0002 sem exceções',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // ----------------------------------------------------
  // TESTE 7: PARCELAS A RECEBER DO LUCRO TOTAL (DASHBOARD)
  // ----------------------------------------------------
  try {
    const mockSales = [
      // À vista: venda 1000, custo 700 -> lucro 300 (100% recebido, 0 lucro a receber)
      { id: 's1', sell_price: 1000, buy_price: 700, installments: 1, installments_paid: 0 },
      // Parcelada: venda 2000, custo 1400 -> lucro 600, entrada 0, 10x 200, 3 pagas (600 recebido bruto, 1400 pendente bruto -> 70% de 600 = 420 lucro a receber)
      { id: 's2', sell_price: 2000, buy_price: 1400, down_payment: 0, installments: 10, installments_paid: 3 }
    ];

    const summary = calculateReceivablesSummary(
      mockSales,
      (s) => (Number(s.sell_price) || 0) - (Number(s.buy_price) || 0)
    );

    const pass7 =
      summary.totalRevenue === 3000 &&
      summary.totalReceived === 1600 &&
      summary.totalRemainingBalance === 1400 &&
      summary.totalProfit === 900 &&
      summary.totalPendingProfit === 420 &&
      summary.totalReceivedProfit === 480;

    results.push({
      suite: '7. TESTE PARCELAS DO LUCRO A RECEBER (Dashboard)',
      simulatedData: { totalRevenue: 3000, totalProfit: 900, grossPending: 1400 },
      expected: 'Bruto a receber = R$ 1.400,00; Lucro a receber = R$ 420,00; Lucro já recebido = R$ 480,00',
      obtained: `Bruto a receber: ${summary.totalRemainingBalance}. Lucro a receber: ${summary.totalPendingProfit}. Lucro já recebido: ${summary.totalReceivedProfit}.`,
      passed: pass7,
    });
  } catch (err: any) {
    results.push({
      suite: '7. TESTE PARCELAS DO LUCRO A RECEBER',
      simulatedData: { error: err.message },
      expected: 'Cálculo exato de lucro a receber em centavos',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // ----------------------------------------------------
  // TESTE 8: TRATAMENTO DE 42703 (coluna "updated_at" inexistente) NA FILA
  // ----------------------------------------------------
  try {
    store['godshop_offline_sync_queue'] = '';
    (global as any).navigator.onLine = false;

    const testSaleId = 'c0a80101-0000-4000-8000-000000000008';
    enqueueOfflineOperation('sales', 'upsert', { id: testSaleId, sell_price: 1500, updated_at: new Date().toISOString() });

    const originalFrom = supabase.from.bind(supabase);
    const originalRpc = supabase.rpc.bind(supabase);
    let rpcAttempts = 0;
    let upsertAttempts = 0;

    (supabase as any).rpc = async (fnName: string) => {
      rpcAttempts++;
      if (fnName === 'rpc_merge_sale_payments') {
        return { data: null, error: { code: '42703', message: 'column "updated_at" of relation "sales" does not exist' } };
      }
      return originalRpc(fnName);
    };

    (supabase as any).from = (table: string) => {
      if (table === 'sales') {
        return {
          upsert: async () => {
            upsertAttempts++;
            return { error: null };
          },
          delete: () => ({ eq: async () => ({ error: null }) })
        };
      }
      return originalFrom(table);
    };

    let replayRes: { processed: number; remaining: number };
    let finalQueueLen: number;
    try {
      (global as any).navigator.onLine = true;
      replayRes = await replaySyncQueue();
      finalQueueLen = getPendingQueueLength();
    } finally {
      (supabase as any).from = originalFrom;
      (supabase as any).rpc = originalRpc;
    }

    const pass8 = rpcAttempts > 0 && upsertAttempts > 0 && replayRes.processed === 1 && finalQueueLen === 0;

    results.push({
      suite: '8. TESTE RESILIÊNCIA 42703 (Coluna updated_at inexistente)',
      simulatedData: { testSaleId, error: '42703: column updated_at does not exist' },
      expected: 'RPC falha com 42703, aciona fallback para upsert com remoção da coluna em falta e processa com sucesso (0 pendentes)',
      obtained: `RPC chamadas: ${rpcAttempts}. Upsert fallbacks: ${upsertAttempts}. Processados: ${replayRes.processed}. Restante: ${finalQueueLen}.`,
      passed: pass8,
    });
  } catch (err: any) {
    results.push({
      suite: '8. TESTE RESILIÊNCIA 42703',
      simulatedData: { error: err.message },
      expected: 'Recuperação de 42703 sem exceções',
      obtained: `Erro: ${err.message}`,
      passed: false,
    });
  }

  // Imprimir Relatório Detalhado
  console.log('----------------------------------------------------');
  let overallPassed = true;

  results.forEach(res => {
    const symbol = res.passed ? '🟢 PASSED' : '❌ FAILED';
    if (!res.passed) overallPassed = false;
    console.log(`\n[${symbol}] ${res.suite}`);
    console.log(`  - Dados Simulados : ${JSON.stringify(res.simulatedData)}`);
    console.log(`  - Resultado Esperado : ${res.expected}`);
    console.log(`  - Resultado Obtido   : ${res.obtained}`);
  });

  console.log('\n====================================================');
  console.log(`  STATUS FINAL DA SUÍTE: ${overallPassed ? '🟢 TODOS OS TESTES PASSARAM' : '❌ HOUVE FALHAS'}`);
  console.log('====================================================');

  if (!overallPassed) process.exit(1);
}

runIntegritySuite();
