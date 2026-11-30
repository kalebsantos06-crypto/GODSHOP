import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  Clock,
  Eye,
  History,
  Lock,
  MessageSquare,
  RotateCcw,
  Save,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  UserCheck,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { db } from '../services/db';
import {
  BillingConfig,
  BillingMessageTemplateKey,
  BillingTemplateConfig,
  CollectionHistoryRecord,
  CollectionLogStatus,
  InstallmentBillingCalculation,
} from '../types';
import {
  BILLING_TEMPLATE_VARIABLES,
  DEFAULT_BILLING_CONFIG,
  buildBillingPortfolioReport,
  getBillingConfig,
  getBillingTemplates,
  renderBillingMessage,
  resetBillingTemplate,
  resolveEffectivePixInfo,
  saveBillingConfig,
  saveBillingTemplates,
} from '../services/billingService';
import { formatBRL } from '../lib/formatCurrency';
import BillingChargeModal from '../components/BillingChargeModal';
import DelinquencyPanel from '../components/DelinquencyPanel';
import { useAuth } from '../types/AuthContext';
import { broadcastLocalChange } from '../services/realtime';
import { cn } from '../lib/utils';

type CollectionsTab = 'panel' | 'history' | 'templates' | 'settings';

const HISTORY_STATUS_META: Record<
  CollectionLogStatus,
  { label: string; className: string }
> = {
  opened_whatsapp: {
    label: 'WhatsApp Aberto (Aguardando Confirmação)',
    className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  },
  copied: {
    label: 'Mensagem Copiada',
    className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  },
  sent_confirmed: {
    label: 'Envio Confirmado',
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  },
  payment_confirmed: {
    label: 'Pagamento Confirmado',
    className: 'bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 border-emerald-600/40',
  },
  cancelled: {
    label: 'Cancelada',
    className: 'bg-muted text-muted-foreground border-border',
  },
};

export default function Collections() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<CollectionsTab>('panel');
  const [config, setConfig] = useState<BillingConfig>(() => getBillingConfig());
  const [draftConfig, setDraftConfig] = useState<BillingConfig>(() => getBillingConfig());
  const [templates, setTemplates] = useState<BillingTemplateConfig[]>(() => getBillingTemplates());
  const [activeTemplateKey, setActiveTemplateKey] = useState<BillingMessageTemplateKey>('detailed_overdue');
  const templateTextareaRef = useRef<HTMLTextAreaElement>(null);

  // History filters & preview
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | CollectionLogStatus>('all');
  const [previewHistoryItem, setPreviewHistoryItem] = useState<CollectionHistoryRecord | null>(null);

  // Modal state
  const [chargeModalOpen, setChargeModalOpen] = useState(false);
  const [selectedCalculation, setSelectedCalculation] = useState<InstallmentBillingCalculation | null>(null);

  // Simulator state in settings
  const [simOriginal, setSimOriginal] = useState<number>(500);
  const [simDaysOverdue, setSimDaysOverdue] = useState<number>(10);

  // Queries
  const { data: sales = [] } = useQuery({
    queryKey: ['sales'],
    queryFn: () => db.sales.list(),
  });
  const { data: clients = [] } = useQuery({
    queryKey: ['clients'],
    queryFn: () => db.clients.list(),
  });
  const { data: iphones = [] } = useQuery({
    queryKey: ['iphones'],
    queryFn: () => db.iphones.list(),
  });
  const { data: consoles = [] } = useQuery({
    queryKey: ['consoles'],
    queryFn: () => db.consoles.list(),
  });
  const { data: products = [] } = useQuery({
    queryKey: ['products'],
    queryFn: () => db.products.list(),
  });
  const { data: snapshots = [] } = useQuery({
    queryKey: ['collection_snapshots'],
    queryFn: () => db.collection_snapshots.list(),
  });
  const { data: collectionHistory = [] } = useQuery<CollectionHistoryRecord[]>({
    queryKey: ['collection_history'],
    queryFn: () => db.collection_history.list(),
  });

  useEffect(() => {
    const syncConfigFromStorage = () => {
      const latest = getBillingConfig();
      setConfig(latest);
      setDraftConfig(latest);
    };
    const syncTemplatesFromStorage = () => {
      setTemplates(getBillingTemplates());
    };
    window.addEventListener('billing_config_updated', syncConfigFromStorage);
    window.addEventListener('billing_templates_updated', syncTemplatesFromStorage);
    window.addEventListener('cloud_sync_completed', syncConfigFromStorage);
    window.addEventListener('cloud_sync_completed', syncTemplatesFromStorage);
    return () => {
      window.removeEventListener('billing_config_updated', syncConfigFromStorage);
      window.removeEventListener('billing_templates_updated', syncTemplatesFromStorage);
      window.removeEventListener('cloud_sync_completed', syncConfigFromStorage);
      window.removeEventListener('cloud_sync_completed', syncTemplatesFromStorage);
    };
  }, []);

  const portfolio = useMemo(
    () => buildBillingPortfolioReport(sales, clients, iphones, consoles, products, config, snapshots),
    [sales, clients, iphones, consoles, products, config, snapshots]
  );

  const filteredHistory = useMemo(() => {
    return (collectionHistory || []).filter((h) => {
      if (historyStatusFilter !== 'all' && h.status !== historyStatusFilter) return false;
      if (historySearch.trim()) {
        const q = historySearch.trim().toLowerCase();
        const matches =
          (h.client_name || '').toLowerCase().includes(q) ||
          (h.product_name || '').toLowerCase().includes(q) ||
          (h.initiated_by_name || '').toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [collectionHistory, historyStatusFilter, historySearch]);

  const handleOpenChargeModal = (calc: InstallmentBillingCalculation) => {
    setSelectedCalculation(calc);
    setChargeModalOpen(true);
  };

  const handleConfirmSentFromHistory = async (record: CollectionHistoryRecord) => {
    try {
      const adminName = user?.name || user?.email || 'Administrador';
      await db.collection_history.update(record.id, {
        status: 'sent_confirmed',
        sent_confirmed_at: new Date().toISOString(),
        sent_confirmed_by: adminName,
      });
      queryClient.invalidateQueries({ queryKey: ['collection_history'] });
      broadcastLocalChange('collection_history');
      toast.success('Envio confirmado no histórico.');
    } catch {
      toast.error('Não foi possível confirmar o envio.');
    }
  };

  const handleMarkHistoryCancelled = async (record: CollectionHistoryRecord) => {
    try {
      await db.collection_history.update(record.id, {
        status: 'cancelled',
      });
      queryClient.invalidateQueries({ queryKey: ['collection_history'] });
      broadcastLocalChange('collection_history');
      toast.info('Tentativa marcada como cancelada no histórico.');
    } catch {
      toast.error('Erro ao atualizar registro.');
    }
  };

  const handleSaveConfig = () => {
    if (draftConfig.toleranceDays < 0 || draftConfig.lateFeePercent < 0 || draftConfig.dailyInterestPercent < 0) {
      toast.error('Os valores numéricos não podem ser negativos.');
      return;
    }
    const saved = saveBillingConfig(draftConfig);
    setConfig(saved);
    setDraftConfig(saved);
    toast.success('Configurações de cobrança salvas e sincronizadas!');
  };

  const handleResetConfig = () => {
    const def = { ...DEFAULT_BILLING_CONFIG, pixKey: resolveEffectivePixInfo() };
    setDraftConfig(def);
    const saved = saveBillingConfig(def);
    setConfig(saved);
    toast.info('Configurações padrão restauradas.');
  };

  const activeTemplate = useMemo(
    () => templates.find((t) => t.key === activeTemplateKey) || templates[0],
    [templates, activeTemplateKey]
  );

  const handleTemplateBodyChange = (nextBody: string) => {
    setTemplates((prev) =>
      prev.map((t) => (t.key === activeTemplateKey ? { ...t, body: nextBody } : t))
    );
  };

  const handleInsertVariable = (token: string) => {
    const el = templateTextareaRef.current;
    if (!el || !activeTemplate) {
      handleTemplateBodyChange((activeTemplate?.body || '') + ' ' + token);
      return;
    }
    const start = el.selectionStart ?? activeTemplate.body.length;
    const end = el.selectionEnd ?? activeTemplate.body.length;
    const updated =
      activeTemplate.body.slice(0, start) + token + activeTemplate.body.slice(end);
    handleTemplateBodyChange(updated);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const handleSaveTemplates = () => {
    const saved = saveBillingTemplates(templates);
    setTemplates(saved);
    toast.success('Modelos de mensagem salvos com sucesso!');
  };

  const handleResetSingleTemplate = () => {
    const updated = resetBillingTemplate(activeTemplateKey);
    setTemplates(updated);
    toast.info('Modelo restaurado para o texto padrão.');
  };

  const simulatorResult = useMemo(() => {
    const principalCents = Math.max(0, Math.round((Number(simOriginal) || 0) * 100));
    const days = Math.max(0, Math.round(Number(simDaysOverdue) || 0));
    const applied = draftConfig.enabled && days > draftConfig.toleranceDays && principalCents > 0;
    const feeCents = applied
      ? Math.round((principalCents * Math.max(0, draftConfig.lateFeePercent)) / 100)
      : 0;
    const interestCents = applied
      ? Math.round((principalCents * Math.max(0, draftConfig.dailyInterestPercent) * days) / 100)
      : 0;
    return {
      applied,
      fee: feeCents / 100,
      interest: interestCents / 100,
      total: (principalCents + feeCents + interestCents) / 100,
    };
  }, [simOriginal, simDaysOverdue, draftConfig]);

  const samplePreviewMessage = useMemo(() => {
    if (!activeTemplate) return '';
    const sampleCalc: InstallmentBillingCalculation = {
      id: 'preview_inst_1',
      saleId: 'preview',
      installmentIndex: 2,
      totalInstallments: 6,
      clientId: 'cli-preview',
      clientName: 'João Silva',
      clientPhone: '32999990000',
      productName: 'iPhone 13 128GB',
      dueDate: format(new Date(Date.now() - 5 * 86400000), 'yyyy-MM-dd'),
      originalAmount: 350,
      paidAmount: 0,
      pendingPrincipal: 350,
      daysOverdue: 5,
      daysUntilDue: 0,
      toleranceDays: config.toleranceDays,
      chargeableDays: 5,
      lateFeeAmount: Number(((350 * config.lateFeePercent) / 100).toFixed(2)),
      dailyInterestAmount: Number(((350 * config.dailyInterestPercent * 5) / 100).toFixed(2)),
      dailyInterestRateApplied: config.dailyInterestPercent,
      lateFeePercentApplied: config.lateFeePercent,
      updatedTotal: Number(
        (
          350 +
          (350 * config.lateFeePercent) / 100 +
          (350 * config.dailyInterestPercent * 5) / 100
        ).toFixed(2)
      ),
      status: 'overdue',
      chargesApplied: config.enabled,
      frozen: false,
      recommendedTemplate: activeTemplate.key,
      saleRef: null,
      clientRef: null,
    };
    return renderBillingMessage(activeTemplate.body, sampleCalc, config);
  }, [activeTemplate, config]);

  return (
    <div className="space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            Cobrança e Inadimplência
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Controle de parcelas vencidas, juros simples diários sobre o valor original e envio revisado via WhatsApp.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            className={cn(
              'px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5',
              config.enabled
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-muted border-border text-muted-foreground'
            )}
          >
            {config.enabled ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
            <span>{config.enabled ? `Encargos Ativos (${config.toleranceDays}d tol.)` : 'Encargos Desativados'}</span>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-border">
        {[
          { id: 'panel' as const, label: 'Painel de Inadimplência', icon: AlertTriangle, count: portfolio.kpis.overdueInstallmentsCount },
          { id: 'history' as const, label: 'Histórico de Cobranças', icon: History, count: collectionHistory.length },
          { id: 'templates' as const, label: 'Modelos de Mensagem', icon: MessageSquare },
          { id: 'settings' as const, label: 'Configurações de Cobrança', icon: Settings2 },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'px-3.5 py-2.5 rounded-t-xl text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer',
                active
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400 bg-emerald-500/5'
                  : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/40'
              )}
            >
              <Icon className="h-4 w-4" />
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span className="text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-muted text-foreground">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: PAINEL DE INADIMPLÊNCIA */}
      {activeTab === 'panel' && (
        <DelinquencyPanel
          portfolio={portfolio}
          onChargeInstallment={handleOpenChargeModal}
        />
      )}

      {/* TAB 2: HISTÓRICO DE COBRANÇAS (AUDITORIA IMUTÁVEL) */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          <div className="bg-card border border-border rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Buscar no histórico por cliente, produto ou administrador..."
                className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-border bg-background text-foreground"
              />
            </div>
            <select
              value={historyStatusFilter}
              onChange={(e) => setHistoryStatusFilter(e.target.value as any)}
              className="px-3 py-2 text-xs rounded-lg border border-border bg-background text-foreground"
            >
              <option value="all">Todos os status</option>
              <option value="opened_whatsapp">WhatsApp Aberto</option>
              <option value="sent_confirmed">Envio Confirmado</option>
              <option value="copied">Mensagem Copiada</option>
              <option value="payment_confirmed">Pagamento Confirmado</option>
              <option value="cancelled">Cancelada</option>
            </select>
          </div>

          <div className="p-3 rounded-xl border border-border bg-muted/30 text-xs text-muted-foreground flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>
              Auditoria financeira preservada: registros de cobrança nunca são apagados e abrir o WhatsApp registra apenas &quot;WhatsApp Aberto&quot; até confirmação manual.
            </span>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-10 text-center text-sm text-muted-foreground">
              Nenhum registro de cobrança encontrado ainda.
            </div>
          ) : (
            <div className="bg-card border border-border rounded-xl divide-y divide-border">
              {filteredHistory.map((log) => {
                const statusInfo = HISTORY_STATUS_META[log.status] || HISTORY_STATUS_META.opened_whatsapp;
                return (
                  <div key={log.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm text-foreground">{log.client_name}</span>
                        <span className="text-xs text-muted-foreground">
                          · {log.product_name} · Parcela {log.installment_index}
                        </span>
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded-md border text-[11px] font-semibold',
                            statusInfo.className
                          )}
                        >
                          {statusInfo.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground font-mono tabular-nums">
                        <span className="flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" />
                          {(() => {
                            try {
                              return format(new Date(log.initiated_at || log.created_at), 'dd/MM/yyyy HH:mm');
                            } catch {
                              return log.initiated_at;
                            }
                          })()}
                        </span>
                        <span>Valor cobrado: <strong className="text-foreground">{formatBRL(log.updated_amount_at_charge)}</strong></span>
                        <span>Multa: {formatBRL(log.late_fee_amount)} · Juros: {formatBRL(log.interest_amount)}</span>
                        <span className="flex items-center gap-1 font-sans">
                          <UserCheck className="h-3.5 w-3.5" />
                          Admin: {log.initiated_by_name}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setPreviewHistoryItem(log)}
                        className="px-3 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Ver Mensagem</span>
                      </button>

                      {log.status === 'opened_whatsapp' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleConfirmSentFromHistory(log)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Confirmar Envio</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMarkHistoryCancelled(log)}
                            className="px-2.5 py-1.5 rounded-lg border border-border hover:bg-muted text-xs text-muted-foreground cursor-pointer"
                          >
                            Não enviada
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MODELOS DE MENSAGEM */}
      {activeTab === 'templates' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 space-y-2">
            {templates.map((tpl) => {
              const selected = tpl.key === activeTemplateKey;
              return (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={() => setActiveTemplateKey(tpl.key)}
                  className={cn(
                    'w-full text-left p-3.5 rounded-xl border transition cursor-pointer',
                    selected
                      ? 'bg-emerald-500/10 border-emerald-500/40 text-foreground'
                      : 'bg-card border-border text-muted-foreground hover:text-foreground hover:bg-muted/40'
                  )}
                >
                  <div className="font-bold text-xs sm:text-sm text-foreground">{tpl.label}</div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">{tpl.description}</div>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-8 bg-card border border-border rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-foreground">{activeTemplate?.label}</h3>
                <p className="text-xs text-muted-foreground">{activeTemplate?.description}</p>
              </div>
              <button
                type="button"
                onClick={handleResetSingleTemplate}
                className="px-3 py-1.5 rounded-lg border border-border hover:bg-muted text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Restaurar Padrão</span>
              </button>
            </div>

            <div>
              <span className="block text-[11px] font-bold uppercase text-muted-foreground mb-2">
                Variáveis Dinâmicas (clique para inserir sem perder os campos)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {BILLING_TEMPLATE_VARIABLES.map((v) => {
                  const used = activeTemplate?.body.includes(v.token);
                  return (
                    <button
                      key={v.token}
                      type="button"
                      onClick={() => handleInsertVariable(v.token)}
                      title={`${v.label} (ex: ${v.example})`}
                      className={cn(
                        'px-2 py-1 rounded-md border text-[11px] font-mono cursor-pointer transition',
                        used
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                          : 'bg-background border-border text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {v.token}
                    </button>
                  );
                })}
              </div>
            </div>

            <textarea
              ref={templateTextareaRef}
              rows={9}
              value={activeTemplate?.body || ''}
              onChange={(e) => handleTemplateBodyChange(e.target.value)}
              className="w-full p-3 text-xs sm:text-sm rounded-xl border border-border bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />

            <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-1.5">
              <span className="text-[11px] font-bold uppercase text-muted-foreground block">
                Pré-visualização Simulada (João Silva · iPhone 13 · 5d atraso)
              </span>
              <pre className="text-xs whitespace-pre-wrap font-sans text-foreground leading-relaxed">
                {samplePreviewMessage}
              </pre>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleSaveTemplates}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>Salvar Modelos de Mensagem</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: CONFIGURAÇÕES DE COBRANÇA */}
      {activeTab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-card border border-border rounded-xl p-4 sm:p-5 space-y-5">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
              <div>
                <h3 className="text-base font-bold text-foreground">Regras de Multa e Juros Diários</h3>
                <p className="text-xs text-muted-foreground">
                  Configurações editáveis pelo administrador e sincronizadas entre web e APK.
                </p>
              </div>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={draftConfig.enabled}
                  onChange={(e) => setDraftConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
                  className="h-4 w-4 accent-emerald-600 cursor-pointer"
                />
                <span className="text-xs font-bold text-foreground">Ativar Cobrança de Atraso</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Dias de Tolerância (carência)
                </label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={draftConfig.toleranceDays}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({ ...prev, toleranceDays: Math.max(0, Number(e.target.value) || 0) }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background text-foreground font-mono"
                />
                <span className="text-[11px] text-muted-foreground">
                  Padrão: 1 dia. Sem multa/juros dentro da tolerância.
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Multa por Atraso (%)
                </label>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={draftConfig.lateFeePercent}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({ ...prev, lateFeePercent: Math.max(0, Number(e.target.value) || 0) }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background text-foreground font-mono"
                />
                <span className="text-[11px] text-muted-foreground">
                  Aplicada uma única vez após tolerância (ex.: 2%).
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Juros Simples por Dia de Atraso (%)
                </label>
                <input
                  type="number"
                  min={0}
                  step={0.001}
                  value={draftConfig.dailyInterestPercent}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({ ...prev, dailyInterestPercent: Math.max(0, Number(e.target.value) || 0) }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background text-foreground font-mono"
                />
                <span className="text-[11px] text-muted-foreground">
                  Ex.: 0,033%/dia (~1% ao mês) sobre o valor original.
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Atraso Prolongado (a partir de dias)
                </label>
                <input
                  type="number"
                  min={2}
                  step={1}
                  value={draftConfig.prolongedOverdueDays}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({ ...prev, prolongedOverdueDays: Math.max(2, Number(e.target.value) || 15) }))
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background text-foreground font-mono"
                />
                <span className="text-[11px] text-muted-foreground">
                  Seleciona automaticamente o modelo de atraso prolongado.
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="p-2.5 rounded-lg border border-border bg-muted/30">
                <span className="block text-[10px] font-bold uppercase text-muted-foreground">Método de Cálculo</span>
                <span className="font-semibold text-foreground">Juros Simples (Sem Juros s/ Juros)</span>
              </div>
              <div className="p-2.5 rounded-lg border border-border bg-muted/30">
                <span className="block text-[10px] font-bold uppercase text-muted-foreground">Base de Cálculo</span>
                <span className="font-semibold text-foreground">Valor Original da Parcela</span>
              </div>
              <div className="p-2.5 rounded-lg border border-border bg-muted/30">
                <span className="block text-[10px] font-bold uppercase text-muted-foreground">Proteção</span>
                <span className="font-semibold text-foreground">Sem Encargos Duplicados</span>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Chave Pix e Dados de Recebimento
                </label>
                <textarea
                  rows={2}
                  value={draftConfig.pixKey}
                  onChange={(e) => setDraftConfig((prev) => ({ ...prev, pixKey: e.target.value }))}
                  placeholder="Ex: Chave Pix (Celular): ... | Titular: ..."
                  className="w-full p-2.5 text-xs sm:text-sm rounded-lg border border-border bg-background text-foreground"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">
                  Instruções de Pagamento Padrão
                </label>
                <textarea
                  rows={2}
                  value={draftConfig.paymentInstructions}
                  onChange={(e) => setDraftConfig((prev) => ({ ...prev, paymentInstructions: e.target.value }))}
                  className="w-full p-2.5 text-xs sm:text-sm rounded-lg border border-border bg-background text-foreground"
                />
              </div>
            </div>

            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-300">
              <strong>Conformidade Legal e Contratual:</strong> Os encargos configurados devem respeitar o contrato firmado com o cliente e os limites previstos na legislação aplicável (CDC / Código Civil). Nunca aplique taxas abusivas ou capitalização de juros.
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={handleResetConfig}
                className="px-3.5 py-2 rounded-xl border border-border hover:bg-muted text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Restaurar Padrões</span>
              </button>
              <button
                type="button"
                onClick={handleSaveConfig}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>Salvar Configurações</span>
              </button>
            </div>
          </div>

          {/* Live Simulator */}
          <div className="lg:col-span-5 bg-card border border-border rounded-xl p-4 sm:p-5 space-y-4 h-fit">
            <div className="flex items-center gap-2 pb-2 border-b border-border">
              <Sliders className="h-4 w-4 text-emerald-600" />
              <h3 className="text-sm font-bold text-foreground">Simulador de Cálculo Simples</h3>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase text-muted-foreground mb-1">
                  Valor Original (R$)
                </label>
                <input
                  type="number"
                  min={1}
                  step={10}
                  value={simOriginal}
                  onChange={(e) => setSimOriginal(Number(e.target.value) || 0)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-muted-foreground mb-1">
                  Dias de Atraso
                </label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={simDaysOverdue}
                  onChange={(e) => setSimDaysOverdue(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border bg-background font-mono"
                />
              </div>
            </div>

            <div className="rounded-xl border border-border bg-muted/30 p-3.5 space-y-2 text-xs font-mono tabular-nums">
              <div className="flex justify-between">
                <span className="text-muted-foreground font-sans">Status da simulação:</span>
                <span className="font-bold font-sans">
                  {!draftConfig.enabled
                    ? 'Cobrança desativada'
                    : simDaysOverdue <= draftConfig.toleranceDays
                      ? `Dentro da tolerância (${draftConfig.toleranceDays}d)`
                      : 'Fora da tolerância (Encargos aplicados)'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground font-sans">Multa ({draftConfig.lateFeePercent}%):</span>
                <span>{formatBRL(simulatorResult.fee)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground font-sans">
                  Juros simples ({simDaysOverdue}d × {draftConfig.dailyInterestPercent}%):
                </span>
                <span>{formatBRL(simulatorResult.interest)}</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-border text-sm font-black">
                <span className="font-sans">Total Atualizado:</span>
                <span className="text-emerald-600 dark:text-emerald-400">
                  {formatBRL(simulatorResult.total)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Detailed WhatsApp Charge Modal */}
      <BillingChargeModal
        isOpen={chargeModalOpen}
        onClose={() => {
          setChargeModalOpen(false);
          setSelectedCalculation(null);
        }}
        calculation={selectedCalculation}
      />

      {/* History Message Preview Modal */}
      {previewHistoryItem &&
        (typeof document !== 'undefined' ? (
          createPortal(
            <div className="fixed inset-0 z-[230] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <div className="bg-card border border-border rounded-2xl max-w-lg w-full max-h-[85dvh] flex flex-col overflow-hidden shadow-2xl">
                <div className="p-3.5 sm:p-4 border-b border-border flex items-center justify-between shrink-0">
                  <div className="min-w-0">
                    <h4 className="font-bold text-sm text-foreground truncate">Mensagem Registrada na Auditoria</h4>
                    <p className="text-xs text-muted-foreground truncate">
                      {previewHistoryItem.client_name} · Parcela {previewHistoryItem.installment_index}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewHistoryItem(null)}
                    className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground cursor-pointer shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="p-3.5 sm:p-4 flex-1 min-h-0 overflow-y-auto custom-scrollbar">
                  <pre className="text-xs whitespace-pre-wrap font-sans leading-relaxed text-foreground">
                    {previewHistoryItem.message_used}
                  </pre>
                </div>
              </div>
            </div>,
            document.body
          )
        ) : null)}
    </div>
  );
}
