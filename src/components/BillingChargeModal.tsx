import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Lock,
  MessageCircle,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import {
  BillingConfig,
  BillingMessageTemplateKey,
  InstallmentBillingCalculation,
} from '../types';
import {
  confirmInstallmentPaymentWithFreeze,
  formatDueDateBR,
  getBillingConfig,
  getBillingTemplates,
  renderBillingMessage,
  resolveEffectivePixInfo,
} from '../services/billingService';
import { openWhatsAppMessage } from '../lib/whatsappUtils';
import { formatBRL } from '../lib/formatCurrency';
import { copyToClipboard } from '../utils/url';
import { db } from '../services/db';
import { useAuth } from '../types/AuthContext';
import { broadcastLocalChange } from '../services/realtime';
import { cn } from '../lib/utils';

interface BillingChargeModalProps {
  isOpen: boolean;
  onClose: () => void;
  calculation: InstallmentBillingCalculation | null;
  onPaymentConfirmed?: () => void;
  onHistoryLogged?: () => void;
}

export default function BillingChargeModal({
  isOpen,
  onClose,
  calculation,
  onPaymentConfirmed,
  onHistoryLogged,
}: BillingChargeModalProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [config, setConfig] = useState<BillingConfig>(() => getBillingConfig());
  const templates = useMemo(() => getBillingTemplates(), [isOpen]);

  const [selectedTemplateKey, setSelectedTemplateKey] = useState<BillingMessageTemplateKey>('detailed_overdue');
  const [messageText, setMessageText] = useState('');
  const [copied, setCopied] = useState(false);
  const [pendingConfirmLogId, setPendingConfirmLogId] = useState<string | null>(null);
  const [isConfirmingPayment, setIsConfirmingPayment] = useState(false);
  const [showPaymentConfirmBox, setShowPaymentConfirmBox] = useState(false);
  const [settledSuccess, setSettledSuccess] = useState(false);

  useEffect(() => {
    if (!isOpen || !calculation) return;
    const latestCfg = getBillingConfig();
    const latestTemplates = getBillingTemplates();
    setConfig(latestCfg);

    const recKey = calculation.recommendedTemplate || 'detailed_overdue';
    setSelectedTemplateKey(recKey);
    const tpl = latestTemplates.find((t) => t.key === recKey) || latestTemplates[0];
    setMessageText(renderBillingMessage(tpl.body, calculation, latestCfg));
    setCopied(false);
    setPendingConfirmLogId(null);
    setShowPaymentConfirmBox(false);
    setSettledSuccess(calculation.status === 'paid');
  }, [isOpen, calculation]);

  if (!isOpen || !calculation) return null;

  const adminId = user?.id || 'admin';
  const adminName = user?.name || user?.email || 'Administrador';
  const effectivePix = resolveEffectivePixInfo(config);

  const handleSelectTemplate = (key: BillingMessageTemplateKey) => {
    setSelectedTemplateKey(key);
    const found = templates.find((t) => t.key === key);
    if (found) {
      setMessageText(renderBillingMessage(found.body, calculation, config));
    }
  };

  const handleResetMessage = () => {
    const found = templates.find((t) => t.key === selectedTemplateKey);
    if (found) {
      setMessageText(renderBillingMessage(found.body, calculation, config));
      toast.info('Mensagem restaurada a partir do modelo selecionado.');
    }
  };

  const logCollectionEvent = async (
    channel: 'whatsapp_link' | 'clipboard',
    status: 'opened_whatsapp' | 'copied'
  ) => {
    const entry = await db.collection_history.create({
      sale_id: calculation.saleId,
      installment_index: calculation.installmentIndex,
      client_id: calculation.clientId,
      client_name: calculation.clientName,
      client_phone: calculation.clientPhone,
      product_name: calculation.productName,
      due_date: calculation.dueDate,
      days_overdue: calculation.daysOverdue,
      original_amount: calculation.originalAmount,
      late_fee_amount: calculation.lateFeeAmount,
      interest_amount: calculation.dailyInterestAmount,
      updated_amount_at_charge: calculation.updatedTotal,
      template_key: selectedTemplateKey,
      message_used: messageText,
      channel,
      status,
      initiated_by_id: adminId,
      initiated_by_name: adminName,
    });

    queryClient.invalidateQueries({ queryKey: ['collection_history'] });
    broadcastLocalChange('collection_history');
    onHistoryLogged?.();
    return entry;
  };

  const handleOpenWhatsApp = async () => {
    if (!calculation.clientPhone || calculation.clientPhone.replace(/\D/g, '').length < 8) {
      toast.error('Cliente sem número de WhatsApp válido cadastrado. Copie a mensagem para enviar manualmente.');
      return;
    }

    const opened = openWhatsAppMessage(calculation.clientPhone, messageText);
    if (!opened) {
      toast.error('Não foi possível montar o link do WhatsApp para este telefone.');
      return;
    }

    try {
      const entry = await logCollectionEvent('whatsapp_link', 'opened_whatsapp');
      setPendingConfirmLogId(entry.id);
      toast.success('WhatsApp aberto para revisão! Confirme após enviar a mensagem.');
    } catch {
      toast.warning('WhatsApp aberto, mas houve erro ao registrar no histórico local.');
    }
  };

  const handleConfirmWhatsAppSent = async () => {
    if (!pendingConfirmLogId) return;
    try {
      await db.collection_history.update(pendingConfirmLogId, {
        status: 'sent_confirmed',
        sent_confirmed_at: new Date().toISOString(),
        sent_confirmed_by: adminName,
      });
      queryClient.invalidateQueries({ queryKey: ['collection_history'] });
      broadcastLocalChange('collection_history');
      setPendingConfirmLogId(null);
      onHistoryLogged?.();
      toast.success('Envio confirmado no histórico de cobranças.');
    } catch {
      toast.error('Erro ao confirmar envio no histórico.');
    }
  };

  const handleCopyMessage = async () => {
    const ok = await copyToClipboard(messageText);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
      try {
        await logCollectionEvent('clipboard', 'copied');
      } catch {
        // non-blocking
      }
      toast.success('Mensagem copiada e registrada no histórico.');
    } else {
      toast.error('Não foi possível copiar o texto.');
    }
  };

  const handleConfirmPayment = async () => {
    if (calculation.status === 'paid' || settledSuccess) return;
    setIsConfirmingPayment(true);
    try {
      await confirmInstallmentPaymentWithFreeze({
        calc: calculation,
        adminUserId: adminId,
        adminUserName: adminName,
        config,
      });

      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['collection_snapshots'] });
      queryClient.invalidateQueries({ queryKey: ['collection_history'] });
      broadcastLocalChange('sales');
      broadcastLocalChange('collection_snapshots');
      broadcastLocalChange('collection_history');

      setSettledSuccess(true);
      setShowPaymentConfirmBox(false);
      // Automatically switch preview to payment confirmation template so admin can send receipt if desired
      const paidTpl = templates.find((t) => t.key === 'payment_confirmed');
      if (paidTpl) {
        setSelectedTemplateKey('payment_confirmed');
        setMessageText(
          renderBillingMessage(
            paidTpl.body,
            { ...calculation, status: 'paid', recommendedTemplate: 'payment_confirmed' },
            config
          )
        );
      }

      toast.success('Pagamento confirmado! Juros diários encerrados e histórico registrado.');
      onPaymentConfirmed?.();
      onHistoryLogged?.();
    } catch (err: any) {
      console.error('[BillingChargeModal] Error confirming payment:', err);
      toast.error(err?.message || 'Erro ao confirmar pagamento da parcela.');
    } finally {
      setIsConfirmingPayment(false);
    }
  };

  const isOverdue = calculation.daysOverdue > 0 && calculation.status !== 'paid' && !settledSuccess;

  const modalContent = (
    <div className="fixed inset-0 z-[220] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] overflow-hidden">
      <div className="bg-card text-foreground border border-border rounded-2xl shadow-2xl w-full max-w-2xl max-h-[calc(100dvh-1.5rem)] sm:max-h-[88dvh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-3.5 py-3 sm:px-5 sm:py-3.5 bg-slate-900 text-white border-b border-white/10 flex items-start justify-between gap-2.5 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <MessageCircle className="h-4 w-4 sm:h-5 sm:w-5 text-emerald-400 shrink-0" />
              <h3 className="text-sm sm:text-base font-bold tracking-tight truncate">
                Detalhamento e Cobrança via WhatsApp
              </h3>
            </div>
            <p className="text-[11px] sm:text-xs text-slate-300 mt-0.5 truncate">
              {calculation.clientName} · {calculation.productName} · Parcela {calculation.installmentIndex}/{calculation.totalInstallments}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
            aria-label="Fechar janela de cobrança"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-3 sm:p-4 overflow-y-auto min-h-0 space-y-3 flex-1 custom-scrollbar">
          {/* Status & Compliance Banner */}
          {(settledSuccess || calculation.status === 'paid') ? (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              <Lock className="h-4 w-4 shrink-0" />
              <span>
                Parcela quitada. A incidência de juros simples diários está encerrada e o valor original da venda foi preservado.
              </span>
            </div>
          ) : calculation.status === 'within_tolerance' ? (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-300">
              <Calendar className="h-4 w-4 shrink-0" />
              <span>
                Em período de tolerância ({calculation.daysOverdue} de {calculation.toleranceDays} dia(s) configurado(s)). Nenhum encargo foi aplicado.
              </span>
            </div>
          ) : isOverdue && !config.enabled ? (
            <div className="p-3 rounded-xl bg-muted border border-border flex items-center gap-2.5 text-xs text-muted-foreground">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                A cobrança automática de multa e juros está desativada nas configurações. Apenas o valor original é cobrado.
              </span>
            </div>
          ) : null}

          {/* Detailed Financial Breakdown BEFORE sending */}
          <div className="rounded-xl border border-border bg-muted/30 p-3 sm:p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Demonstrativo do Cálculo (Juros Simples)
              </span>
              <span className="text-[11px] font-medium text-muted-foreground font-mono tabular-nums">
                Vencimento: {formatDueDateBR(calculation.dueDate)}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 rounded-lg bg-background border border-border">
                <span className="block text-[10px] uppercase font-semibold text-muted-foreground">
                  Valor Original
                </span>
                <span className="text-sm font-bold font-mono tabular-nums text-foreground">
                  {formatBRL(calculation.originalAmount)}
                </span>
              </div>

              <div className="p-2.5 rounded-lg bg-background border border-border">
                <span className="block text-[10px] uppercase font-semibold text-muted-foreground">
                  Atraso / Tolerância
                </span>
                <span
                  className={cn(
                    'text-sm font-bold font-mono tabular-nums',
                    calculation.daysOverdue > calculation.toleranceDays
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-foreground'
                  )}
                >
                  {calculation.daysOverdue}d / {calculation.toleranceDays}d
                </span>
              </div>

              <div className="p-2.5 rounded-lg bg-background border border-border">
                <span className="block text-[10px] uppercase font-semibold text-muted-foreground">
                  Multa ({calculation.lateFeePercentApplied}%)
                </span>
                <span className="text-sm font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  {formatBRL(calculation.lateFeeAmount)}
                </span>
              </div>

              <div className="p-2.5 rounded-lg bg-background border border-border">
                <span className="block text-[10px] uppercase font-semibold text-muted-foreground">
                  Juros ({calculation.chargeableDays}d × {calculation.dailyInterestRateApplied}%)
                </span>
                <span className="text-sm font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  {formatBRL(calculation.dailyInterestAmount)}
                </span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-border">
              <div className="text-[11px] text-muted-foreground">
                Base: parcela original · Sem capitalização · Sem encargos duplicados
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-xs font-semibold uppercase text-muted-foreground">Total Atualizado:</span>
                <span
                  className={cn(
                    'text-lg font-black font-mono tabular-nums',
                    calculation.chargesApplied && !settledSuccess
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  )}
                >
                  {formatBRL(calculation.updatedTotal)}
                </span>
              </div>
            </div>
          </div>

          {/* Pix & Payment Instructions Info */}
          <div className="rounded-xl border border-border bg-background p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="font-bold text-muted-foreground uppercase text-[10px] block">
                Chave Pix configurada para recebimento
              </span>
              <span className="font-mono text-foreground whitespace-pre-wrap break-all">
                {effectivePix}
              </span>
            </div>
            {calculation.clientPhone ? (
              <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                WhatsApp: {calculation.clientPhone}
              </span>
            ) : (
              <span className="text-[11px] text-red-500 font-semibold shrink-0">
                Telefone não cadastrado
              </span>
            )}
          </div>

          {/* Template selector */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Modelo de Mensagem
              </label>
              <button
                type="button"
                onClick={handleResetMessage}
                className="text-[11px] font-semibold text-primary hover:underline flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Regerar texto do modelo
              </button>
            </div>
            <select
              value={selectedTemplateKey}
              onChange={(e) => handleSelectTemplate(e.target.value as BillingMessageTemplateKey)}
              className="w-full px-3 py-2 text-xs sm:text-sm rounded-xl border border-border bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {templates.map((tpl) => (
                <option key={tpl.key} value={tpl.key}>
                  {tpl.label}
                </option>
              ))}
            </select>
          </div>

          {/* Editable message preview */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Revisar Mensagem Antes de Enviar
              </label>
              <span className="text-[11px] text-muted-foreground">
                Edite livremente se precisar ajustar o texto
              </span>
            </div>
            <textarea
              rows={5}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              className="w-full min-h-[112px] max-h-[220px] p-2.5 sm:p-3 text-xs sm:text-sm leading-relaxed rounded-xl border border-border bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500 resize-y"
            />
          </div>

          {/* Explicit Post-WhatsApp-Open Confirmation Prompt */}
          {pendingConfirmLogId && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-foreground">
                <strong className="block font-bold">WhatsApp aberto — envio ainda pendente de confirmação</strong>
                <span className="text-muted-foreground">
                  O registro foi salvo como &quot;WhatsApp aberto&quot;. Só confirme após enviar a mensagem ao cliente.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPendingConfirmLogId(null)}
                  className="px-3 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted transition cursor-pointer"
                >
                  Manter como aberto
                </button>
                <button
                  type="button"
                  onClick={handleConfirmWhatsAppSent}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Confirmar Envio Realizado
                </button>
              </div>
            </div>
          )}

          {/* Payment Confirmation Inline Step */}
          {showPaymentConfirmBox && !settledSuccess && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-foreground">
                <strong className="block font-bold">Confirmar pagamento da {calculation.installmentIndex}ª parcela?</strong>
                <span className="text-muted-foreground">
                  A parcela será marcada como paga ({formatBRL(calculation.updatedTotal)}), encerrando os juros diários e gravando auditoria financeira.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowPaymentConfirmBox(false)}
                  disabled={isConfirmingPayment}
                  className="px-3 py-1.5 rounded-lg border border-border text-xs font-semibold hover:bg-muted transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConfirmPayment}
                  disabled={isConfirmingPayment}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {isConfirmingPayment ? 'Confirmando...' : 'Confirmar Quitação'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-3 sm:p-3.5 bg-muted/40 border-t border-border flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 w-full sm:w-auto">
            {!settledSuccess && calculation.status !== 'paid' && (
              <button
                type="button"
                onClick={() => setShowPaymentConfirmBox(true)}
                className="w-full sm:w-auto justify-center px-3 py-2 rounded-xl border border-emerald-600/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>Dar Baixa e Parar Juros</span>
              </button>
            )}
          </div>

          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto sm:ml-auto">
            <button
              type="button"
              onClick={handleCopyMessage}
              className="w-full sm:w-auto justify-center px-3 py-2 rounded-xl border border-border bg-background hover:bg-muted text-foreground text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-500 shrink-0" /> : <Copy className="h-4 w-4 shrink-0" />}
              <span>{copied ? 'Copiado!' : 'Copiar Mensagem'}</span>
            </button>

            <button
              type="button"
              onClick={handleOpenWhatsApp}
              className="w-full sm:w-auto justify-center px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold flex items-center gap-2 shadow-sm transition cursor-pointer"
            >
              <MessageCircle className="h-4 w-4 shrink-0" />
              <span>Cobrar pelo WhatsApp</span>
              <ExternalLink className="h-3.5 w-3.5 opacity-80 shrink-0" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
