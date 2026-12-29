import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  Download,
  Package,
  Wallet,
  X,
} from 'lucide-react';
import { formatBRL } from '../lib/formatCurrency';
import { safeFormatDate } from '../lib/dateUtils';
import {
  AnnualClosingPreview,
  createAnnualClosingRecord,
  downloadClosingCsv,
} from '../services/annualClosingService';
import { cn } from '../lib/utils';

interface AnnualCashClosingModalProps {
  isOpen: boolean;
  onClose: () => void;
  preview: AnnualClosingPreview;
  defaultYear: number;
  closedBy: string;
  onConfirmClose: (params: { year: number; label: string; notes: string }) => Promise<void> | void;
}

export default function AnnualCashClosingModal({
  isOpen,
  onClose,
  preview,
  defaultYear,
  closedBy,
  onConfirmClose,
}: AnnualCashClosingModalProps) {
  const [year, setYear] = useState<number>(defaultYear);
  const [label, setLabel] = useState<string>(`Fechamento Anual ${defaultYear}`);
  const [notes, setNotes] = useState<string>('');
  const [confirmed, setConfirmed] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setYear(defaultYear);
      setLabel(`Fechamento Anual ${defaultYear}`);
      setNotes('');
      setConfirmed(false);
      setIsSubmitting(false);
    }
  }, [isOpen, defaultYear]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleYearChange = (val: string) => {
    const parsed = parseInt(val, 10);
    const prevAutoLabel = `Fechamento Anual ${year}`;
    if (!Number.isNaN(parsed)) {
      setYear(parsed);
      if (!label.trim() || label.trim() === prevAutoLabel) {
        setLabel(`Fechamento Anual ${parsed}`);
      }
    }
  };

  const handleDownloadPreviewCsv = () => {
    const previewRecord = createAnnualClosingRecord({
      year: year || defaultYear,
      label: label.trim() || `Fechamento Anual ${year || defaultYear}`,
      notes: notes.trim(),
      closedBy,
      preview,
    });
    downloadClosingCsv(previewRecord);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmed || isSubmitting) return;
    const safeYear = Number.isFinite(year) && year >= 2000 && year <= 2100 ? year : defaultYear;
    const safeLabel = label.trim() || `Fechamento Anual ${safeYear}`;

    setIsSubmitting(true);
    try {
      await onConfirmClose({
        year: safeYear,
        label: safeLabel,
        notes: notes.trim(),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="annual-closing-modal-title"
    >
      <div
        className="absolute inset-0"
        onClick={() => !isSubmitting && onClose()}
      />

      <form
        onSubmit={handleSubmit}
        className="relative z-10 w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-border bg-background shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-border/70 bg-muted/30">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0">
              <CalendarCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="annual-closing-modal-title"
                className="text-base sm:text-lg font-bold text-foreground leading-tight"
              >
                Fechamento de Caixa Anual
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                Período: {safeFormatDate(preview.periodStart, 'dd/MM/yyyy')} até{' '}
                {safeFormatDate(preview.periodEnd, 'dd/MM/yyyy')} · {preview.salesCount}{' '}
                {preview.salesCount === 1 ? 'venda no ciclo' : 'vendas no ciclo'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Fechar modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 custom-scrollbar">
          {/* Two-column financial breakdown */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Closed / zeroed */}
            <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />
                <span>Será fechado e zerado no Dashboard</span>
              </div>

              <div className="divide-y divide-border/60 text-sm">
                <div className="flex items-center justify-between py-2 first:pt-0">
                  <span className="text-muted-foreground text-xs">Vendas no ciclo</span>
                  <span className="font-semibold text-foreground tabular-nums">{preview.salesCount}</span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-muted-foreground text-xs">Faturamento bruto</span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {formatBRL(preview.grossRevenue)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-muted-foreground text-xs">Total recebido</span>
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {formatBRL(preview.totalReceived)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-muted-foreground text-xs">Lucro total</span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {formatBRL(preview.totalProfit)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-muted-foreground text-xs">Lucro já recebido</span>
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {formatBRL(preview.receivedProfit)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 last:pb-0">
                  <span className="text-muted-foreground text-xs">Assinaturas no ciclo</span>
                  <span className="font-medium text-foreground text-xs tabular-nums">
                    {preview.signedSalesCount} ass. · {preview.pendingSignatureCount} pend.
                  </span>
                </div>
              </div>
            </div>

            {/* Kept visible */}
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                <Wallet className="h-3.5 w-3.5 shrink-0" />
                <span>Mantido 100% visível e ativo</span>
              </div>

              <div className="divide-y divide-amber-500/15 text-sm">
                <div className="flex items-center justify-between py-2 first:pt-0">
                  <span className="text-muted-foreground text-xs">Parcelas a receber (bruto)</span>
                  <span className="font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                    {formatBRL(preview.carriedOverPendingGross)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-muted-foreground text-xs">Lucro a receber</span>
                  <span className="font-bold text-sky-600 dark:text-sky-400 tabular-nums">
                    {formatBRL(preview.carriedOverPendingProfit)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-muted-foreground text-xs">Parcelas pendentes</span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {preview.carriedOverPendingCount}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-muted-foreground text-xs flex items-center gap-1.5">
                    <Package className="h-3 w-3 text-muted-foreground" />
                    Itens em estoque
                  </span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {preview.stockCountAtClose}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 last:pb-0">
                  <span className="text-muted-foreground text-xs">Custo de estoque</span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {formatBRL(preview.stockCostAtClose)}
                  </span>
                </div>
              </div>

              <p className="text-[11px] text-muted-foreground leading-relaxed pt-1">
                As cobranças de WhatsApp, notificações e baixas de parcelas continuam funcionando normalmente mesmo após o fechamento.
              </p>
            </div>
          </div>

          {preview.salesCount === 0 && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                Não há vendas novas neste ciclo aberto. Você ainda pode registrar um fechamento formal para documentar o saldo transportado.
              </span>
            </div>
          )}

          {/* Form fields */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="closing-year"
                className="text-xs font-semibold text-foreground block"
              >
                Ano de referência
              </label>
              <input
                id="closing-year"
                type="number"
                min={2000}
                max={2100}
                value={year}
                onChange={(e) => handleYearChange(e.target.value)}
                required
                className="w-full h-10 px-3 rounded-lg border border-border bg-background text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>

            <div className="sm:col-span-2 space-y-1.5">
              <label
                htmlFor="closing-label"
                className="text-xs font-semibold text-foreground block"
              >
                Nome do fechamento
              </label>
              <input
                id="closing-label"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={`Fechamento Anual ${year}`}
                required
                className="w-full h-10 px-3 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="closing-notes"
              className="text-xs font-semibold text-foreground block"
            >
              Observações (opcional)
            </label>
            <textarea
              id="closing-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder="Ex.: Retirada de lucro do ano, saldo inicial para o próximo ciclo..."
              className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
            />
          </div>

          {/* Required confirmation checkbox */}
          <label className="flex items-start gap-2.5 p-3 rounded-xl border border-border bg-muted/20 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border text-primary accent-primary shrink-0 cursor-pointer"
            />
            <span className="text-xs text-foreground leading-relaxed">
              Entendo que os indicadores do ciclo atual no Dashboard serão zerados, mantendo o histórico de vendas, o estoque e todas as parcelas a receber visíveis.
            </span>
          </label>
        </div>

        {/* Footer */}
        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 px-5 py-3.5 border-t border-border/70 bg-muted/20">
          <button
            type="button"
            onClick={handleDownloadPreviewCsv}
            disabled={isSubmitting}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold text-foreground transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Baixar Prévia (CSV)
          </button>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="inline-flex items-center justify-center h-9 px-4 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold text-foreground transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={!confirmed || isSubmitting}
              className={cn(
                'inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                confirmed && !isSubmitting
                  ? 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm'
                  : 'bg-muted text-muted-foreground cursor-not-allowed'
              )}
            >
              <CalendarCheck className="h-3.5 w-3.5" />
              {isSubmitting ? 'Fechando caixa...' : 'Fechar Caixa e Zerar'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );

  return createPortal(modalContent, document.body);
}
