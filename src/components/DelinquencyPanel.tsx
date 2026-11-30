import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Filter,
  MessageCircle,
  Search,
} from 'lucide-react';
import { InstallmentBillingCalculation } from '../types';
import { BillingPortfolioReport, formatDueDateBR } from '../services/billingService';
import { fromCents, toCents } from '../lib/dateUtils';
import { formatBRL } from '../lib/formatCurrency';
import { cn } from '../lib/utils';

export type DelinquencyStatusFilter =
  | 'default_delinquency'
  | 'all'
  | 'overdue'
  | 'prolonged_overdue'
  | 'within_tolerance'
  | 'due_today'
  | 'upcoming'
  | 'paid';

const STATUS_META: Record<
  InstallmentBillingCalculation['status'],
  { label: string; badgeClass: string }
> = {
  prolonged_overdue: {
    label: 'Atraso Prolongado',
    badgeClass: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30',
  },
  overdue: {
    label: 'Vencida',
    badgeClass: 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/25',
  },
  within_tolerance: {
    label: 'Em Tolerância',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  },
  due_today: {
    label: 'Vence Hoje',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  },
  upcoming: {
    label: 'A Vencer',
    badgeClass: 'bg-muted text-muted-foreground border-border',
  },
  paid: {
    label: 'Paga / Quitada',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  },
};

interface DelinquencyPanelProps {
  portfolio: BillingPortfolioReport;
  onChargeInstallment: (calculation: InstallmentBillingCalculation) => void;
}

export default function DelinquencyPanel({
  portfolio,
  onChargeInstallment,
}: DelinquencyPanelProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [clientFilter, setClientFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<DelinquencyStatusFilter>('default_delinquency');
  const [daysBucketFilter, setDaysBucketFilter] = useState<'all' | '1_5' | '6_15' | '16_30' | '30_plus'>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const clientFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of [...portfolio.allPendingInstallments, ...portfolio.paidWithSnapshotInstallments]) {
      const key = item.clientId || item.clientName;
      if (key && !map.has(key)) map.set(key, item.clientName);
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [portfolio]);

  const filteredInstallments = useMemo(() => {
    const baseList =
      statusFilter === 'paid'
        ? portfolio.paidWithSnapshotInstallments
        : statusFilter === 'all'
          ? [...portfolio.allPendingInstallments, ...portfolio.paidWithSnapshotInstallments]
          : portfolio.allPendingInstallments;

    return baseList.filter((item) => {
      if (statusFilter === 'default_delinquency') {
        const isActionable =
          item.status === 'prolonged_overdue' ||
          item.status === 'overdue' ||
          item.status === 'within_tolerance' ||
          item.status === 'due_today';
        if (!isActionable) return false;
      } else if (statusFilter !== 'all' && statusFilter !== 'paid') {
        if (item.status !== statusFilter) return false;
      }

      if (clientFilter !== 'all') {
        const itemKey = item.clientId || item.clientName;
        if (itemKey !== clientFilter) return false;
      }

      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const matches =
          item.clientName.toLowerCase().includes(q) ||
          item.clientPhone.toLowerCase().includes(q) ||
          item.productName.toLowerCase().includes(q);
        if (!matches) return false;
      }

      if (startDate && item.dueDate < startDate) return false;
      if (endDate && item.dueDate > endDate) return false;

      if (daysBucketFilter !== 'all') {
        if (daysBucketFilter === '1_5' && !(item.daysOverdue >= 1 && item.daysOverdue <= 5)) return false;
        if (daysBucketFilter === '6_15' && !(item.daysOverdue >= 6 && item.daysOverdue <= 15)) return false;
        if (daysBucketFilter === '16_30' && !(item.daysOverdue >= 16 && item.daysOverdue <= 30)) return false;
        if (daysBucketFilter === '30_plus' && !(item.daysOverdue > 30)) return false;
      }

      return true;
    });
  }, [portfolio, statusFilter, clientFilter, searchTerm, startDate, endDate, daysBucketFilter]);

  const filteredTotals = useMemo(() => {
    let originalCents = 0;
    let lateFeeCents = 0;
    let interestCents = 0;
    let updatedCents = 0;

    for (const item of filteredInstallments) {
      originalCents += toCents(item.originalAmount);
      lateFeeCents += toCents(item.lateFeeAmount);
      interestCents += toCents(item.dailyInterestAmount);
      updatedCents += toCents(item.updatedTotal);
    }

    return {
      original: fromCents(originalCents),
      lateFee: fromCents(lateFeeCents),
      interest: fromCents(interestCents),
      updated: fromCents(updatedCents),
    };
  }, [filteredInstallments]);

  const handleClearFilters = () => {
    setSearchTerm('');
    setClientFilter('all');
    setStatusFilter('default_delinquency');
    setDaysBucketFilter('all');
    setStartDate('');
    setEndDate('');
  };

  return (
    <div className="space-y-5">
      {/* Portfolio KPI Cards (click status KPIs to filter quickly) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('overdue')}
          className={cn(
            'text-left bg-card border rounded-xl p-3.5 transition hover:border-red-500/40 cursor-pointer',
            statusFilter === 'overdue' ? 'border-red-500/50 bg-red-500/[0.04]' : 'border-border'
          )}
        >
          <span className="block text-[11px] font-semibold uppercase text-muted-foreground">
            Total Vencido (Atualizado)
          </span>
          <span className="mt-1 block text-lg font-black font-mono tabular-nums text-red-600 dark:text-red-400">
            {formatBRL(portfolio.kpis.totalOverdueUpdated)}
          </span>
          <span className="text-[11px] text-muted-foreground font-mono tabular-nums">
            Orig: {formatBRL(portfolio.kpis.totalOverdueOriginal)}
          </span>
        </button>

        <div className="bg-card border border-border rounded-xl p-3.5">
          <span className="block text-[11px] font-semibold uppercase text-muted-foreground">
            Total de Juros
          </span>
          <span className="mt-1 block text-lg font-black font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {formatBRL(portfolio.kpis.totalInterestCalculated)}
          </span>
          <span className="text-[11px] text-muted-foreground">Juros simples</span>
        </div>

        <div className="bg-card border border-border rounded-xl p-3.5">
          <span className="block text-[11px] font-semibold uppercase text-muted-foreground">
            Total de Multas
          </span>
          <span className="mt-1 block text-lg font-black font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {formatBRL(portfolio.kpis.totalLateFees)}
          </span>
          <span className="text-[11px] text-muted-foreground">Sem duplicação</span>
        </div>

        <div className="bg-card border border-border rounded-xl p-3.5">
          <span className="block text-[11px] font-semibold uppercase text-muted-foreground">
            Clientes Inadimplentes
          </span>
          <span className="mt-1 block text-lg font-black font-mono tabular-nums text-foreground">
            {portfolio.kpis.delinquentClientsCount}
          </span>
          <span className="text-[11px] text-muted-foreground">Com parcelas em atraso</span>
        </div>

        <button
          type="button"
          onClick={() => setStatusFilter('overdue')}
          className={cn(
            'text-left bg-card border rounded-xl p-3.5 transition hover:border-red-500/40 cursor-pointer',
            statusFilter === 'overdue' ? 'border-red-500/50 bg-red-500/[0.04]' : 'border-border'
          )}
        >
          <span className="block text-[11px] font-semibold uppercase text-muted-foreground">
            Parcelas Vencidas
          </span>
          <span className="mt-1 block text-lg font-black font-mono tabular-nums text-red-600 dark:text-red-400">
            {portfolio.kpis.overdueInstallmentsCount}
          </span>
          <span className="text-[11px] text-muted-foreground">Fora da tolerância</span>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('due_today')}
          className={cn(
            'text-left bg-card border rounded-xl p-3.5 transition hover:border-sky-500/40 cursor-pointer',
            statusFilter === 'due_today' ? 'border-sky-500/50 bg-sky-500/[0.04]' : 'border-border'
          )}
        >
          <span className="block text-[11px] font-semibold uppercase text-muted-foreground">
            Vencendo Hoje
          </span>
          <span className="mt-1 block text-lg font-black font-mono tabular-nums text-sky-600 dark:text-sky-400">
            {portfolio.kpis.dueTodayCount}
          </span>
          <span className="text-[11px] text-muted-foreground">Vencimento na data</span>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('within_tolerance')}
          className={cn(
            'text-left bg-card border rounded-xl p-3.5 transition hover:border-amber-500/40 cursor-pointer',
            statusFilter === 'within_tolerance' ? 'border-amber-500/50 bg-amber-500/[0.04]' : 'border-border'
          )}
        >
          <span className="block text-[11px] font-semibold uppercase text-muted-foreground">
            Na Tolerância
          </span>
          <span className="mt-1 block text-lg font-black font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {portfolio.kpis.withinToleranceCount}
          </span>
          <span className="text-[11px] text-muted-foreground">Sem encargos ainda</span>
        </button>
      </div>

      {/* Search & Filter Toolbar */}
      <div className="bg-card border border-border rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Pesquisa rápida de cliente, telefone ou produto..."
              aria-label="Pesquisar cliente, telefone ou produto"
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm rounded-lg border border-border bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <select
              value={clientFilter}
              onChange={(e) => setClientFilter(e.target.value)}
              aria-label="Filtrar por cliente"
              className="px-2.5 py-2 text-xs rounded-lg border border-border bg-background text-foreground"
            >
              <option value="all">Todos os clientes</option>
              {clientFilterOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as DelinquencyStatusFilter)}
              aria-label="Filtrar por status"
              className="px-2.5 py-2 text-xs rounded-lg border border-border bg-background text-foreground"
            >
              <option value="default_delinquency">Vencidas, Tolerância e Hoje</option>
              <option value="overdue">Somente Vencidas</option>
              <option value="prolonged_overdue">Atraso Prolongado</option>
              <option value="within_tolerance">Dentro da Tolerância</option>
              <option value="due_today">Vencendo Hoje</option>
              <option value="upcoming">A Vencer</option>
              <option value="paid">Pagas (Com Auditoria)</option>
              <option value="all">Todas as Parcelas</option>
            </select>

            <select
              value={daysBucketFilter}
              onChange={(e) => setDaysBucketFilter(e.target.value as any)}
              aria-label="Filtrar por dias de atraso"
              className="px-2.5 py-2 text-xs rounded-lg border border-border bg-background text-foreground"
            >
              <option value="all">Qualquer atraso</option>
              <option value="1_5">1 a 5 dias de atraso</option>
              <option value="6_15">6 a 15 dias de atraso</option>
              <option value="16_30">16 a 30 dias de atraso</option>
              <option value="30_plus">Acima de 30 dias</option>
            </select>

            <button
              type="button"
              onClick={handleClearFilters}
              className="px-2.5 py-2 text-xs font-semibold rounded-lg border border-border bg-muted/50 hover:bg-muted text-foreground flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Filter className="h-3.5 w-3.5" />
              <span>Limpar Filtros</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <span>Vencimento de:</span>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-2 py-1 rounded border border-border bg-background text-foreground text-xs"
            />
          </div>
          <div className="flex items-center gap-2">
            <span>até:</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-2 py-1 rounded border border-border bg-background text-foreground text-xs"
            />
          </div>
          <span className="ml-auto font-mono tabular-nums">
            {filteredInstallments.length} parcela(s) exibida(s)
          </span>
        </div>
      </div>

      {/* Filtered Totals Summary Strip (Original, Multa, Juros Simples, Total Atualizado) */}
      {filteredInstallments.length > 0 && (
        <div className="bg-card border border-border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="font-bold uppercase tracking-wider text-muted-foreground">
            Totais da Seleção ({filteredInstallments.length} parcela{filteredInstallments.length === 1 ? '' : 's'})
          </span>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-mono tabular-nums">
            <span>
              <span className="text-muted-foreground font-sans">Original: </span>
              <strong className="text-foreground">{formatBRL(filteredTotals.original)}</strong>
            </span>
            <span>
              <span className="text-muted-foreground font-sans">Multa: </span>
              <strong className="text-amber-600 dark:text-amber-400">{formatBRL(filteredTotals.lateFee)}</strong>
            </span>
            <span>
              <span className="text-muted-foreground font-sans">Juros simples: </span>
              <strong className="text-amber-600 dark:text-amber-400">{formatBRL(filteredTotals.interest)}</strong>
            </span>
            <span>
              <span className="text-muted-foreground font-sans">Total Atualizado: </span>
              <strong className="text-red-600 dark:text-red-400 text-sm">{formatBRL(filteredTotals.updated)}</strong>
            </span>
          </div>
        </div>
      )}

      {/* Installments List (Responsive Table on Desktop + Cards on Mobile) */}
      {filteredInstallments.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-10 text-center space-y-2">
          <CheckCircle2 className="h-10 w-10 text-emerald-500 mx-auto" />
          <p className="text-sm font-bold text-foreground">
            Nenhuma parcela encontrada para os filtros selecionados.
          </p>
          <p className="text-xs text-muted-foreground">
            Altere o filtro de status para &quot;Todas as Parcelas&quot; para visualizar também parcelas a vencer ou quitadas.
          </p>
        </div>
      ) : (
        <div className="bg-card border border-border rounded-xl overflow-hidden">
          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-[11px] font-bold uppercase text-muted-foreground">
                  <th className="py-3 px-4">Cliente / Produto</th>
                  <th className="py-3 px-3">Parcela</th>
                  <th className="py-3 px-3">Vencimento</th>
                  <th className="py-3 px-3">Atraso / Tol.</th>
                  <th className="py-3 px-3 text-right">Original</th>
                  <th className="py-3 px-3 text-right">Multa</th>
                  <th className="py-3 px-3 text-right">Juros Simples</th>
                  <th className="py-3 px-3 text-right">Total Atualizado</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-4 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {filteredInstallments.map((item) => {
                  const isOverdueRow =
                    item.status === 'overdue' || item.status === 'prolonged_overdue';
                  const statusMeta = STATUS_META[item.status];
                  return (
                    <tr
                      key={item.id}
                      className={cn(
                        'transition-colors',
                        isOverdueRow
                          ? 'bg-red-500/[0.04] hover:bg-red-500/[0.08]'
                          : item.status === 'within_tolerance'
                            ? 'bg-amber-500/[0.04] hover:bg-amber-500/[0.08]'
                            : 'hover:bg-muted/40'
                      )}
                    >
                      <td className="py-3 px-4">
                        <div className="font-bold text-foreground">{item.clientName}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {item.productName}
                          {item.clientPhone ? ` · ${item.clientPhone}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums font-semibold">
                        {item.installmentIndex}/{item.totalInstallments}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums">
                        {formatDueDateBR(item.dueDate)}
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums">
                        {item.daysOverdue > 0 ? (
                          <span className={isOverdueRow ? 'text-red-600 dark:text-red-400 font-bold' : 'text-amber-600 font-semibold'}>
                            {item.daysOverdue}d / {item.toleranceDays}d
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            Em dia ({item.toleranceDays}d)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        {formatBRL(item.originalAmount)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                        <div>{formatBRL(item.lateFeeAmount)}</div>
                        {item.lateFeePercentApplied > 0 && (
                          <div className="text-[10px] text-muted-foreground">
                            {item.lateFeePercentApplied}%
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                        <div>{formatBRL(item.dailyInterestAmount)}</div>
                        {item.chargeableDays > 0 && item.dailyInterestRateApplied > 0 && (
                          <div className="text-[10px] text-muted-foreground">
                            {item.chargeableDays}d × {item.dailyInterestRateApplied}%
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-black text-foreground">
                        {formatBRL(item.updatedTotal)}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={cn(
                            'inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold whitespace-nowrap',
                            statusMeta.badgeClass
                          )}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onChargeInstallment(item)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer whitespace-nowrap"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          <span>Cobrar pelo WhatsApp</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-border bg-muted/40 text-xs font-bold">
                  <td colSpan={4} className="py-3 px-4 text-muted-foreground uppercase">
                    Totais da Lista ({filteredInstallments.length})
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-foreground">
                    {formatBRL(filteredTotals.original)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                    {formatBRL(filteredTotals.lateFee)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                    {formatBRL(filteredTotals.interest)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-red-600 dark:text-red-400">
                    {formatBRL(filteredTotals.updated)}
                  </td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Mobile / APK Cards */}
          <div className="md:hidden divide-y divide-border">
            {filteredInstallments.map((item) => {
              const isOverdueRow =
                item.status === 'overdue' || item.status === 'prolonged_overdue';
              const statusMeta = STATUS_META[item.status];
              return (
                <div
                  key={item.id}
                  className={cn(
                    'p-4 space-y-3',
                    isOverdueRow ? 'bg-red-500/[0.04]' : ''
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="font-bold text-sm text-foreground truncate">
                        {item.clientName}
                      </h4>
                      <p className="text-xs text-muted-foreground truncate">
                        {item.productName} · Parcela {item.installmentIndex}/{item.totalInstallments}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded-md border text-[10px] font-bold shrink-0',
                        statusMeta.badgeClass
                      )}
                    >
                      {statusMeta.label}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-muted-foreground block text-[10px] uppercase">Vencimento</span>
                      <span className="font-mono tabular-nums font-semibold">
                        {formatDueDateBR(item.dueDate)}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[10px] uppercase">Atraso / Tolerância</span>
                      <span className={cn('font-mono tabular-nums font-bold', isOverdueRow ? 'text-red-600 dark:text-red-400' : '')}>
                        {item.daysOverdue}d / {item.toleranceDays}d
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[10px] uppercase">Valor Original</span>
                      <span className="font-mono tabular-nums font-semibold">
                        {formatBRL(item.originalAmount)}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block text-[10px] uppercase">Multa + Juros Simples</span>
                      <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400">
                        {formatBRL(item.lateFeeAmount)} + {formatBRL(item.dailyInterestAmount)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-border/60 text-xs">
                    <span className="text-muted-foreground font-semibold">Total Atualizado:</span>
                    <span className="font-mono tabular-nums font-black text-sm text-red-600 dark:text-red-400">
                      {formatBRL(item.updatedTotal)}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => onChargeInstallment(item)}
                    className="w-full py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>Cobrar pelo WhatsApp</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
