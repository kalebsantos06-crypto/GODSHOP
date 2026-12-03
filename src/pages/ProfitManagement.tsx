import React, { useMemo, useState, useEffect, Suspense, lazy } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  TrendingUp,
  DollarSign,
  Wallet,
  Clock,
  Percent,
  Search,
  RefreshCw,
  Download,
  Target,
  Check,
  Pencil,
  Gift,
  ShoppingBag,
  ArrowUpRight,
  AlertCircle,
  FileText,
  Layers,
  Calendar,
  X,
} from 'lucide-react';
import { useDebouncedValue } from '../hooks/useDebouncedValue';

const ProfitChartPanel = lazy(() => import('../components/ProfitChartPanel'));
import {
  startOfMonth,
  endOfMonth,
  startOfDay,
  subDays,
  subMonths,
  startOfYear,
  eachMonthOfInterval,
} from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { toast } from 'sonner';

import { db } from '../services/db';
import { formatBRL } from '../lib/formatCurrency';
import {
  calculateReceivablesSummary,
  getSaleClient,
  getSaleReceivedCents,
  getCalculatedInstallments,
  fromCents,
  toCents,
  parseLocalDate,
  safeFormatDate,
} from '../lib/dateUtils';
import { cn } from '../lib/utils';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import LoadingScreen from '../components/LoadingScreen';
import type { AccessorySale, GiftDispatch, GiftPurchase } from '../types';

type PeriodFilter = 'all' | 'today' | 'this_month' | '30d' | '90d' | 'this_year';
type CategoryFilter = 'all' | 'iphone' | 'console' | 'product';
type StatusFilter = 'all' | 'settled' | 'pending' | 'missing_cost';
type SortField = 'date' | 'profit' | 'margin' | 'revenue';

interface EnrichedSaleRow {
  sale: any;
  saleDate: Date;
  clientName: string;
  itemName: string;
  category: 'iphone' | 'console' | 'product';
  categoryLabel: string;
  paymentMethod: string;
  sellPrice: number;
  buyPrice: number;
  profit: number;
  marginPct: number;
  receivedAmount: number;
  pendingAmount: number;
  receivedProfit: number;
  pendingProfit: number;
  isSettled: boolean;
  missingCost: boolean;
  installments: number;
  installmentsPaid: number;
}

const GOAL_STORAGE_KEY = 'godshop_monthly_profit_goal';

export default function ProfitManagement() {
  const queryClient = useQueryClient();

  const [period, setPeriod] = useState<PeriodFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 250);
  const [sortBy, setSortBy] = useState<SortField>('date');
  const [visibleLimit, setVisibleLimit] = useState(50);
  const [isSyncing, setIsSyncing] = useState(false);

  useEffect(() => {
    setVisibleLimit(50);
  }, [period, categoryFilter, statusFilter, debouncedSearchTerm, sortBy]);

  const [monthlyGoal, setMonthlyGoal] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(GOAL_STORAGE_KEY));
      return Number.isFinite(saved) && saved > 0 ? saved : 10000;
    } catch {
      return 10000;
    }
  });
  const [isEditingGoal, setIsEditingGoal] = useState(false);
  const [goalInput, setGoalInput] = useState<string>(() => String(monthlyGoal));
  const [isMonthlyModalOpen, setIsMonthlyModalOpen] = useState(false);

  const { data: sales = [], isLoading: loadingSales, refetch: refetchSales } = useQuery({
    queryKey: ['sales'],
    queryFn: () => db.sales.list(),
    staleTime: 1000 * 60 * 3,
  });

  const { data: iphones = [], isLoading: loadingIphones, refetch: refetchIphones } = useQuery({
    queryKey: ['iphones'],
    queryFn: () => db.iphones.list(),
    staleTime: 1000 * 60 * 3,
  });

  const { data: consoles = [], isLoading: loadingConsoles, refetch: refetchConsoles } = useQuery({
    queryKey: ['consoles'],
    queryFn: () => db.consoles.list(),
    staleTime: 1000 * 60 * 3,
  });

  const { data: products = [], isLoading: loadingProducts, refetch: refetchProducts } = useQuery({
    queryKey: ['products'],
    queryFn: () => db.products.list(),
    staleTime: 1000 * 60 * 3,
  });

  const { data: clients = [], isLoading: loadingClients, refetch: refetchClients } = useQuery({
    queryKey: ['clients'],
    queryFn: () => db.clients.list(),
    staleTime: 1000 * 60 * 5,
  });

  const { data: accessorySales = [] } = useQuery<AccessorySale[]>({
    queryKey: ['accessory_sales'],
    queryFn: () => db.accessory_sales.list(),
    staleTime: 1000 * 60 * 5,
  });

  const { data: giftDispatches = [] } = useQuery<GiftDispatch[]>({
    queryKey: ['gift_dispatches'],
    queryFn: () => db.gift_dispatches.list(),
    staleTime: 1000 * 60 * 5,
  });

  const { data: giftPurchases = [] } = useQuery<GiftPurchase[]>({
    queryKey: ['gift_purchases'],
    queryFn: () => db.gift_purchases.list(),
    staleTime: 1000 * 60 * 5,
  });

  const isDateInPeriod = (dateValue: string | Date | undefined, activePeriod: PeriodFilter): boolean => {
    if (activePeriod === 'all') return true;
    if (!dateValue) return false;
    const d = typeof dateValue === 'string' ? parseLocalDate(dateValue) : dateValue;
    if (isNaN(d.getTime())) return false;

    const now = new Date();
    const todayStart = startOfDay(now);

    switch (activePeriod) {
      case 'today':
        return d >= todayStart;
      case 'this_month':
        return d >= startOfMonth(now) && d <= endOfMonth(now);
      case '30d':
        return d >= startOfDay(subDays(now, 30));
      case '90d':
        return d >= startOfDay(subDays(now, 90));
      case 'this_year':
        return d >= startOfYear(now);
      default:
        return true;
    }
  };

  const enrichedSales = useMemo<EnrichedSaleRow[]>(() => {
    const iphonesById = new Map<string, any>((iphones || []).map((i: any) => [i.id, i]));
    const consolesById = new Map<string, any>((consoles || []).map((c: any) => [c.id, c]));
    const productsById = new Map<string, any>((products || []).map((p: any) => [p.id, p]));
    return (sales || [])
      .filter((s: any) => Boolean(s))
      .map((sale: any) => {
        const client = getSaleClient(sale, clients);
        const clientName = client?.name || sale.client_name || 'Cliente';

        let parsedItems = sale.items;
        if (typeof parsedItems === 'string') {
          try {
            const p = JSON.parse(parsedItems);
            if (Array.isArray(p)) parsedItems = p;
          } catch {
            parsedItems = [];
          }
        }

        let itemName = sale.item_name || 'Item vendido';
        let category: 'iphone' | 'console' | 'product' = 'product';
        let categoryLabel = 'Produto';

        if (Array.isArray(parsedItems) && parsedItems.length > 0) {
          itemName = parsedItems.map((it: any) => it?.name).filter(Boolean).join(' + ') || itemName;
          const firstType = parsedItems[0]?.type;
          if (firstType === 'iphone' || sale.iphone_id) {
            category = 'iphone';
            categoryLabel = 'iPhone';
          } else if (firstType === 'console' || sale.console_id) {
            category = 'console';
            categoryLabel = 'Eletrônico';
          } else {
            category = 'product';
            categoryLabel = 'Produto';
          }
        } else if (sale.iphone_id) {
          const iphone = iphonesById.get(sale.iphone_id);
          itemName = iphone ? `${iphone.model} ${iphone.storage || ''}`.trim() : itemName;
          category = 'iphone';
          categoryLabel = 'iPhone';
        } else if (sale.console_id) {
          const con = consolesById.get(sale.console_id);
          itemName = con ? `${con.model} ${con.version || ''}`.trim() : itemName;
          category = 'console';
          categoryLabel = 'Eletrônico';
        } else if (sale.product_id) {
          const prod = productsById.get(sale.product_id);
          itemName = prod ? prod.name : itemName;
          category = 'product';
          categoryLabel = prod?.category || 'Produto';
        }

        const sellPrice = Math.max(0, Number(sale.sell_price) || 0);
        const buyPrice = Math.max(0, Number(db.getBuyPrice(sale, iphones, consoles, products)) || 0);
        const profit = sellPrice - buyPrice;
        const marginPct = sellPrice > 0 ? (profit / sellPrice) * 100 : 0;

        const sellPriceCents = toCents(sellPrice);
        const profitCents = toCents(profit);
        const receivedCents = getSaleReceivedCents(sale);
        const remainingGrossCents = Math.max(0, sellPriceCents - receivedCents);
        const installments = Math.max(1, Math.round(Number(sale.installments) || 1));
        const installmentsPaid = Math.max(0, Math.round(Number(sale.installments_paid) || 0));

        let pendingProfitCents = 0;
        if (installments > 1 && sellPriceCents > 0 && remainingGrossCents > 0) {
          const clampedRemaining = Math.min(sellPriceCents, remainingGrossCents);
          pendingProfitCents = Math.round((profitCents * clampedRemaining) / sellPriceCents);
        }
        const receivedProfitCents = profitCents - pendingProfitCents;

        return {
          sale,
          saleDate: parseLocalDate(sale.sale_date),
          clientName,
          itemName,
          category,
          categoryLabel,
          paymentMethod: sale.payment_method || 'À Vista',
          sellPrice,
          buyPrice,
          profit,
          marginPct,
          receivedAmount: fromCents(receivedCents),
          pendingAmount: fromCents(remainingGrossCents),
          receivedProfit: fromCents(receivedProfitCents),
          pendingProfit: fromCents(pendingProfitCents),
          isSettled: remainingGrossCents <= 0 || installments <= 1,
          missingCost: buyPrice <= 0 && sellPrice > 0,
          installments,
          installmentsPaid,
        };
      });
  }, [sales, clients, iphones, consoles, products]);

  const filteredRows = useMemo(() => {
    const query = debouncedSearchTerm.trim().toLowerCase();
    const filtered = enrichedSales.filter((row) => {
      if (!isDateInPeriod(row.saleDate, period)) return false;
      if (categoryFilter !== 'all' && row.category !== categoryFilter) return false;
      if (statusFilter === 'settled' && !row.isSettled) return false;
      if (statusFilter === 'pending' && row.isSettled) return false;
      if (statusFilter === 'missing_cost' && !row.missingCost) return false;

      if (query) {
        const hay = `${row.clientName} ${row.itemName} ${row.paymentMethod} ${row.categoryLabel}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'profit':
          return b.profit - a.profit;
        case 'margin':
          return b.marginPct - a.marginPct;
        case 'revenue':
          return b.sellPrice - a.sellPrice;
        case 'date':
        default:
          return b.saleDate.getTime() - a.saleDate.getTime();
      }
    });
  }, [enrichedSales, period, categoryFilter, statusFilter, debouncedSearchTerm, sortBy]);

  const visibleRows = useMemo(
    () => filteredRows.slice(0, visibleLimit),
    [filteredRows, visibleLimit]
  );

  const filteredAccessorySales = useMemo(
    () => (accessorySales || []).filter((a) => isDateInPeriod(a.sale_date || a.created_at, period)),
    [accessorySales, period]
  );

  const filteredGiftDispatches = useMemo(
    () => (giftDispatches || []).filter((g) => isDateInPeriod(g.dispatch_date || g.created_at, period)),
    [giftDispatches, period]
  );

  const filteredGiftPurchases = useMemo(
    () => (giftPurchases || []).filter((g) => isDateInPeriod(g.purchase_date || g.created_at, period)),
    [giftPurchases, period]
  );

  const summary = useMemo(() => {
    let totalRevenueCents = 0;
    let totalReceivedCents = 0;
    let totalProfitCents = 0;
    let totalPendingProfitCents = 0;
    let salesCost = 0;
    let missingCostCount = 0;

    for (const r of filteredRows) {
      const sellPriceCents = Math.max(0, toCents(r.sellPrice));
      const profitCents = toCents(r.profit);
      const receivedCents = Math.max(0, toCents(r.receivedAmount));
      const remainingGrossCents = Math.max(0, sellPriceCents - receivedCents);

      totalRevenueCents += sellPriceCents;
      totalReceivedCents += receivedCents;
      totalProfitCents += profitCents;
      if (r.installments > 1 && sellPriceCents > 0 && remainingGrossCents > 0) {
        const clampedRemaining = Math.min(sellPriceCents, remainingGrossCents);
        totalPendingProfitCents += Math.round((profitCents * clampedRemaining) / sellPriceCents);
      }
      salesCost += r.buyPrice;
      if (r.missingCost) missingCostCount += 1;
    }

    const receivables = {
      totalRevenue: fromCents(totalRevenueCents),
      totalReceived: fromCents(totalReceivedCents),
      totalRemainingBalance: fromCents(Math.max(0, totalRevenueCents - totalReceivedCents)),
      totalProfit: fromCents(totalProfitCents),
      totalReceivedProfit: fromCents(totalProfitCents - totalPendingProfitCents),
      totalPendingProfit: fromCents(totalPendingProfitCents),
    };

    const accessoryRevenue = filteredAccessorySales.reduce((sum, a) => sum + (Number(a.total_price) || 0), 0);
    const accessoryProfit = filteredAccessorySales.reduce((sum, a) => sum + (Number(a.total_profit) || 0), 0);
    const accessoryCost = filteredAccessorySales.reduce(
      (sum, a) => sum + (Number(a.unit_cost) || 0) * (Number(a.quantity) || 1),
      0
    );

    const giftDispatchCost = filteredGiftDispatches.reduce((sum, g) => sum + (Number(g.total_cost) || 0), 0);
    const giftPurchaseCost = filteredGiftPurchases.reduce((sum, g) => sum + (Number(g.total_cost) || 0), 0);

    const totalRevenue = receivables.totalRevenue + accessoryRevenue;
    const totalCost = salesCost + accessoryCost;
    const totalProfit = receivables.totalProfit + accessoryProfit;
    const totalReceivedProfit = receivables.totalReceivedProfit + accessoryProfit;
    const totalPendingProfit = receivables.totalPendingProfit;
    const netProfitAfterGifts = totalProfit - giftDispatchCost;
    const avgMarginPct = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;
    const roiPct = totalCost > 0 ? (totalProfit / totalCost) * 100 : 0;

    return {
      ...receivables,
      salesCost,
      accessoryRevenue,
      accessoryProfit,
      accessoryCost,
      giftDispatchCost,
      giftPurchaseCost,
      combinedRevenue: totalRevenue,
      combinedCost: totalCost,
      combinedProfit: totalProfit,
      combinedReceivedProfit: totalReceivedProfit,
      combinedPendingProfit: totalPendingProfit,
      netProfitAfterGifts,
      avgMarginPct,
      roiPct,
      missingCostCount,
    };
  }, [filteredRows, filteredAccessorySales, filteredGiftDispatches, filteredGiftPurchases]);

  // Current month goal metrics (always computed against current calendar month)
  const currentMonthMetrics = useMemo(() => {
    const now = new Date();
    const mStart = startOfMonth(now);
    const mEnd = endOfMonth(now);
    const monthSalesProfit = enrichedSales
      .filter((r) => r.saleDate >= mStart && r.saleDate <= mEnd)
      .reduce((sum, r) => sum + r.profit, 0);
    const monthAccProfit = (accessorySales || [])
      .filter((a) => {
        const d = parseLocalDate(a.sale_date || a.created_at);
        return d >= mStart && d <= mEnd;
      })
      .reduce((sum, a) => sum + (Number(a.total_profit) || 0), 0);
    const currentProfit = monthSalesProfit + monthAccProfit;
    const progressPct = monthlyGoal > 0 ? Math.min(100, Math.max(0, (currentProfit / monthlyGoal) * 100)) : 0;
    const rawPct = monthlyGoal > 0 ? (currentProfit / monthlyGoal) * 100 : 0;
    const remaining = Math.max(0, monthlyGoal - currentProfit);
    return {
      monthLabel: safeFormatDate(now, 'MMMM yyyy', { locale: ptBR }),
      currentProfit,
      progressPct,
      rawPct,
      remaining,
    };
  }, [enrichedSales, accessorySales, monthlyGoal]);

  // Comprehensive monthly receivables and profit breakdown based on installment schedules & accessory sales
  const monthlyReceivablesBreakdown = useMemo(() => {
    const map = new Map<string, { key: string; label: string; grossReceivable: number; profitReceivable: number; realizedProfit: number; saleCount: number }>();

    // Helper to get or init month bucket
    const getBucket = (dateObj: Date) => {
      const year = dateObj.getFullYear();
      const month = dateObj.getMonth();
      const key = `${year}-${String(month + 1).padStart(2, '0')}`;
      const label = safeFormatDate(dateObj, 'MMMM yyyy', { locale: ptBR });
      // Capitalize month
      const capitalized = label.charAt(0).toUpperCase() + label.slice(1);
      if (!map.has(key)) {
        map.set(key, { key, label: capitalized, grossReceivable: 0, profitReceivable: 0, realizedProfit: 0, saleCount: 0 });
      }
      return map.get(key)!;
    };

    // 1. Iterate over all sales and distribute installments across their due dates
    for (const r of enrichedSales) {
      if (!r.sale) continue;
      const sellPriceCents = toCents(r.sellPrice);
      const profitCents = toCents(r.profit);
      if (sellPriceCents <= 0) continue;

      const installments = r.installments;
      const calculatedInsts = getCalculatedInstallments(r.sale);

      if (installments > 1 && calculatedInsts.length > 1) {
        // Spread only unpaid installments across their respective month
        for (const inst of calculatedInsts) {
          const paidCents = toCents(inst.paidAmount);
          const expectedCents = toCents(inst.expectedAmount);
          const isPaid = inst.status === 'fully_paid' || paidCents >= expectedCents;
          if (isPaid) continue; // Skip already paid installments

          const due = typeof inst.dueDate === 'string' ? parseLocalDate(inst.dueDate) : (inst.dueDate instanceof Date ? inst.dueDate : parseLocalDate(String(inst.dueDate)));
          if (isNaN(due.getTime())) continue;
          const bucket = getBucket(due);
          const remainingInstCents = Math.max(0, expectedCents - paidCents);

          // Proportional profit for remaining unpaid amount of this installment
          const instProfitCents = Math.round((profitCents * remainingInstCents) / sellPriceCents);

          bucket.grossReceivable += fromCents(remainingInstCents);
          bucket.profitReceivable += fromCents(instProfitCents);
          bucket.saleCount += 1;
        }
      }
    }

    // 2. Include accessory sales in their sale month
    for (const acc of accessorySales || []) {
      const d = parseLocalDate(acc.sale_date || acc.created_at);
      if (isNaN(d.getTime())) continue;
      const bucket = getBucket(d);
      const accProfit = Number(acc.total_profit) || 0;
      const accTotal = Number(acc.total_price) || 0;
      bucket.grossReceivable += accTotal;
      bucket.profitReceivable += accProfit;
      bucket.realizedProfit += accProfit;
    }

    return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key));
  }, [enrichedSales, accessorySales]);

  // 6-month revenue, cost and profit evolution (single O(N) bucket pass)
  const monthlyEvolution = useMemo(() => {
    const now = new Date();
    const months = eachMonthOfInterval({
      start: subMonths(startOfMonth(now), 5),
      end: startOfMonth(now),
    });

    const buckets = new Map<string, { name: string; revenue: number; cost: number; profit: number }>();
    const orderedKeys: string[] = [];
    for (const m of months) {
      const key = `${m.getFullYear()}-${m.getMonth()}`;
      orderedKeys.push(key);
      buckets.set(key, {
        name: safeFormatDate(m, 'MMM/yy', { locale: ptBR }),
        revenue: 0,
        cost: 0,
        profit: 0,
      });
    }

    for (const r of enrichedSales) {
      if (categoryFilter !== 'all' && r.category !== categoryFilter) continue;
      const d = r.saleDate;
      const b = buckets.get(`${d.getFullYear()}-${d.getMonth()}`);
      if (b) {
        b.revenue += r.sellPrice;
        b.cost += r.buyPrice;
        b.profit += r.profit;
      }
    }

    if (categoryFilter === 'all') {
      for (const a of accessorySales || []) {
        const d = parseLocalDate(a.sale_date || a.created_at);
        const b = buckets.get(`${d.getFullYear()}-${d.getMonth()}`);
        if (b) {
          b.profit += Number(a.total_profit) || 0;
        }
      }
    }

    return orderedKeys.map((k) => {
      const b = buckets.get(k)!;
      return {
        name: b.name,
        Faturamento: Number(b.revenue.toFixed(2)),
        Custo: Number(b.cost.toFixed(2)),
        Lucro: Number(b.profit.toFixed(2)),
      };
    });
  }, [enrichedSales, accessorySales, categoryFilter]);

  // Category breakdown
  const categoryBreakdown = useMemo(() => {
    const buckets: Record<string, { label: string; count: number; revenue: number; cost: number; profit: number }> = {
      iphone: { label: 'iPhones', count: 0, revenue: 0, cost: 0, profit: 0 },
      console: { label: 'Consoles & Eletrônicos', count: 0, revenue: 0, cost: 0, profit: 0 },
      product: { label: 'Produtos Gerais', count: 0, revenue: 0, cost: 0, profit: 0 },
    };

    for (const r of filteredRows) {
      const b = buckets[r.category];
      b.count += 1;
      b.revenue += r.sellPrice;
      b.cost += r.buyPrice;
      b.profit += r.profit;
    }

    const list = Object.values(buckets);
    if (filteredAccessorySales.length > 0) {
      list.push({
        label: 'Acessórios Avulsos',
        count: filteredAccessorySales.length,
        revenue: summary.accessoryRevenue,
        cost: summary.accessoryCost,
        profit: summary.accessoryProfit,
      });
    }

    const maxProfit = Math.max(1, ...list.map((b) => Math.abs(b.profit)));
    return list
      .filter((b) => b.count > 0)
      .sort((a, b) => b.profit - a.profit)
      .map((b) => ({
        ...b,
        marginPct: b.revenue > 0 ? (b.profit / b.revenue) * 100 : 0,
        sharePct: Math.min(100, Math.max(4, (Math.max(0, b.profit) / maxProfit) * 100)),
      }));
  }, [filteredRows, filteredAccessorySales, summary]);

  const paymentBreakdown = useMemo(() => {
    const map = new Map<string, { method: string; count: number; profit: number; revenue: number }>();
    for (const r of filteredRows) {
      const key = r.paymentMethod || 'Outro';
      const existing = map.get(key) || { method: key, count: 0, profit: 0, revenue: 0 };
      existing.count += 1;
      existing.profit += r.profit;
      existing.revenue += r.sellPrice;
      map.set(key, existing);
    }
    return Array.from(map.values()).sort((a, b) => b.profit - a.profit);
  }, [filteredRows]);

  const handleSaveGoal = () => {
    const numeric = Number(goalInput.replace(/[^\d.,]/g, '').replace(',', '.'));
    if (!Number.isFinite(numeric) || numeric <= 0) {
      toast.error('Informe um valor válido maior que zero para a meta.');
      return;
    }
    setMonthlyGoal(numeric);
    localStorage.setItem(GOAL_STORAGE_KEY, String(numeric));
    setIsEditingGoal(false);
    toast.success(`Meta mensal atualizada para ${formatBRL(numeric)}`);
  };

  const handleSync = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    const tid = toast.loading('Atualizando dados financeiros...');
    try {
      await db.pullFromCloud();
      await Promise.all([
        refetchSales(),
        refetchIphones(),
        refetchConsoles(),
        refetchProducts(),
        refetchClients(),
        queryClient.invalidateQueries({ queryKey: ['accessory_sales'] }),
        queryClient.invalidateQueries({ queryKey: ['gift_dispatches'] }),
        queryClient.invalidateQueries({ queryKey: ['gift_purchases'] }),
      ]);
      toast.success('Lucros atualizados em tempo real!', { id: tid });
    } catch {
      toast.error('Falha ao sincronizar com a nuvem.', { id: tid });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleExportCSV = () => {
    if (filteredRows.length === 0) {
      toast.info('Não há vendas filtradas para exportar.');
      return;
    }
    const headers = [
      'Data',
      'Cliente',
      'Item',
      'Categoria',
      'Pagamento',
      'Custo Compra',
      'Valor Venda',
      'Lucro',
      'Margem %',
      'Lucro Recebido',
      'Lucro a Receber',
      'Situacao',
    ];
    const lines = filteredRows.map((r) => [
      safeFormatDate(r.saleDate, 'dd/MM/yyyy'),
      `"${r.clientName.replace(/"/g, '""')}"`,
      `"${r.itemName.replace(/"/g, '""')}"`,
      r.categoryLabel,
      r.paymentMethod,
      r.buyPrice.toFixed(2),
      r.sellPrice.toFixed(2),
      r.profit.toFixed(2),
      r.marginPct.toFixed(1),
      r.receivedProfit.toFixed(2),
      r.pendingProfit.toFixed(2),
      r.isSettled ? 'Quitada' : 'Parcelada',
    ]);
    const csv = [headers.join(';'), ...lines.map((l) => l.join(';'))].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `godshop-lucros-${safeFormatDate(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Relatório CSV de lucros exportado!');
  };

  const isLoading = loadingSales || loadingIphones || loadingConsoles || loadingProducts || loadingClients;

  if (isLoading && sales.length === 0) {
    return <LoadingScreen message="Carregando Gestão dos Lucros..." />;
  }

  const periodOptions: { id: PeriodFilter; label: string }[] = [
    { id: 'all', label: 'Todo Período' },
    { id: 'today', label: 'Hoje' },
    { id: 'this_month', label: 'Este Mês' },
    { id: '30d', label: '30 Dias' },
    { id: '90d', label: '90 Dias' },
    { id: 'this_year', label: 'Este Ano' },
  ];

  return (
    <div className="space-y-6 animate-slide-up">
      {/* Header & Top Action Contract */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-500 mb-1">
            <TrendingUp className="h-3.5 w-3.5" />
            <span>Inteligência Financeira</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
            Gestão dos Lucros
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Controle de lucro líquido real, margem por categoria, recebimentos de parcelas e meta mensal.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsMonthlyModalOpen(true)}
            className="px-3.5 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Calendar className="h-3.5 w-3.5" />
            Recebíveis por Mês
          </button>
          <button
            type="button"
            onClick={handleExportCSV}
            className="px-3.5 py-2 rounded-xl border border-border bg-card hover:bg-muted text-xs font-semibold text-foreground flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar CSV
          </button>
          <button
            type="button"
            onClick={handleSync}
            disabled={isSyncing}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', isSyncing && 'animate-spin')} />
            {isSyncing ? 'Sincronizando...' : 'Atualizar'}
          </button>
        </div>
      </div>

      {/* Period & Quick Filter Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {periodOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setPeriod(opt.id)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 border',
                period === opt.id
                  ? 'bg-emerald-600 text-white border-emerald-500'
                  : 'bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted/60'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as CategoryFilter)}
            aria-label="Filtrar por categoria"
            className="px-3 py-1.5 rounded-lg border border-border bg-card text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
          >
            <option value="all">Todas Categorias</option>
            <option value="iphone">iPhones</option>
            <option value="console">Consoles & Eletrônicos</option>
            <option value="product">Produtos Gerais</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            aria-label="Filtrar por situação"
            className="px-3 py-1.5 rounded-lg border border-border bg-card text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
          >
            <option value="all">Todas Vendas</option>
            <option value="settled">Quitadas / Recebidas</option>
            <option value="pending">Com Parcelas Pendentes</option>
            <option value="missing_cost">Sem Custo Informado</option>
          </select>
        </div>
      </div>

      {/* Primary KPI Grid (Single-Elevation, Tabular Numerals) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card className="border border-border bg-card shadow-none">
          <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Lucro Total do Período
            </CardTitle>
            <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-500">
              <DollarSign className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-extrabold text-emerald-500 tabular-nums">
              {formatBRL(summary.combinedProfit)}
            </div>
            <p className="text-xs text-muted-foreground mt-1 tabular-nums">
              {filteredRows.length} venda(s){filteredAccessorySales.length > 0 ? ` + ${filteredAccessorySales.length} acessório(s)` : ''}
            </p>
          </CardContent>
        </Card>

        <Card className="border border-border bg-card shadow-none">
          <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Lucro Já Recebido (Caixa)
            </CardTitle>
            <div className="p-2 rounded-lg bg-sky-500/10 text-sky-500">
              <Wallet className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-extrabold text-foreground tabular-nums">
              {formatBRL(summary.combinedReceivedProfit)}
            </div>
            <p className="text-xs text-muted-foreground mt-1 tabular-nums">
              Dinheiro líquido já realizado em caixa
            </p>
          </CardContent>
        </Card>

        <Card className="border border-border bg-card shadow-none">
          <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Lucro a Receber (Parcelas)
            </CardTitle>
            <div className="p-2 rounded-lg bg-amber-500/10 text-amber-500">
              <Clock className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-extrabold text-amber-500 tabular-nums">
              {formatBRL(summary.combinedPendingProfit)}
            </div>
            <p className="text-xs text-muted-foreground mt-1 tabular-nums">
              Fração de lucro em parcelas pendentes ({formatBRL(summary.totalRemainingBalance)} bruto)
            </p>
          </CardContent>
        </Card>

        <Card className="border border-border bg-card shadow-none">
          <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Margem Média &amp; ROI
            </CardTitle>
            <div className="p-2 rounded-lg bg-violet-500/10 text-violet-500">
              <Percent className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-extrabold text-foreground tabular-nums">
              {summary.avgMarginPct.toFixed(1)}%
            </div>
            <p className="text-xs text-muted-foreground mt-1 tabular-nums">
              Retorno sobre custo (ROI): {summary.roiPct.toFixed(1)}%
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Operational Ledger Strip: Revenue vs Cost vs Gifts vs True Net */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-border rounded-xl bg-card divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden">
        <div className="p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground block">
            Faturamento Bruto
          </span>
          <span className="text-lg font-bold text-foreground tabular-nums mt-0.5 block">
            {formatBRL(summary.combinedRevenue)}
          </span>
        </div>
        <div className="p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground block">
            Custo dos Itens Vendidos
          </span>
          <span className="text-lg font-bold text-foreground tabular-nums mt-0.5 block">
            {formatBRL(summary.combinedCost)}
          </span>
        </div>
        <div className="p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
            <Gift className="h-3 w-3 text-pink-500" />
            Custo em Mimos/Brindes
          </span>
          <span className="text-lg font-bold text-rose-500 tabular-nums mt-0.5 block">
            {formatBRL(summary.giftDispatchCost)}
          </span>
        </div>
        <div className="p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground block">
            Resultado Real Pós-Brindes
          </span>
          <span className="text-lg font-bold text-emerald-500 tabular-nums mt-0.5 block">
            {formatBRL(summary.netProfitAfterGifts)}
          </span>
        </div>
      </div>

      {/* Missing Cost Warning if applicable */}
      {summary.missingCostCount > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2.5 text-amber-600 dark:text-amber-400">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>
              <strong>{summary.missingCostCount}</strong> venda(s) no filtro estão sem preço de compra cadastrado — o lucro delas aparece igual ao valor total de venda.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter(statusFilter === 'missing_cost' ? 'all' : 'missing_cost')}
            className="px-3 py-1.5 rounded-lg border border-amber-500/30 bg-background hover:bg-muted text-foreground font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
          >
            {statusFilter === 'missing_cost' ? 'Mostrar Todas' : 'Ver Pendentes de Custo'}
          </button>
        </div>
      )}

      {/* Monthly Profit Target Tracker */}
      <Card className="border border-border bg-card shadow-none">
        <CardContent className="p-4 sm:p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-500">
                <Target className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-foreground capitalize">
                  Meta de Lucro — {currentMonthMetrics.monthLabel}
                </h2>
                <p className="text-xs text-muted-foreground tabular-nums">
                  Realizado no mês: <strong className="text-foreground">{formatBRL(currentMonthMetrics.currentProfit)}</strong> de{' '}
                  <strong className="text-foreground">{formatBRL(monthlyGoal)}</strong>
                </p>
              </div>
            </div>

            {isEditingGoal ? (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  step="100"
                  value={goalInput}
                  onChange={(e) => setGoalInput(e.target.value)}
                  className="w-32 px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
                <button
                  type="button"
                  onClick={handleSaveGoal}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                  Salvar
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setGoalInput(String(monthlyGoal));
                  setIsEditingGoal(true);
                }}
                className="px-3 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer self-start sm:self-auto"
              >
                <Pencil className="h-3 w-3" />
                Ajustar Meta
              </button>
            )}
          </div>

          <div className="w-full h-2.5 rounded-full bg-muted overflow-hidden">
            <div
              className={cn(
                'h-full rounded-full transition-all duration-500',
                currentMonthMetrics.rawPct >= 100 ? 'bg-emerald-500' : 'bg-sky-500'
              )}
              style={{ width: `${currentMonthMetrics.progressPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground mt-2 tabular-nums">
            <span className="font-semibold text-foreground">
              {currentMonthMetrics.rawPct.toFixed(1)}% atingido
            </span>
            <span>
              {currentMonthMetrics.remaining > 0
                ? `Faltam ${formatBRL(currentMonthMetrics.remaining)} para bater a meta`
                : 'Meta mensal batida!'}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Analytics Row: Monthly Chart + Category Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2 border border-border bg-card shadow-none">
          <CardHeader className="pb-2 border-b border-border/60">
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-emerald-500" />
              Evolução Mensal: Faturamento, Custo &amp; Lucro
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5">
            <Suspense fallback={<div className="w-full h-[290px] rounded-xl bg-muted/20 animate-pulse flex items-center justify-center text-xs text-muted-foreground">Carregando gráfico...</div>}>
              <ProfitChartPanel data={monthlyEvolution} />
            </Suspense>
          </CardContent>
        </Card>

        <Card className="border border-border bg-card shadow-none">
          <CardHeader className="pb-2 border-b border-border/60">
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <Layers className="h-4 w-4 text-sky-500" />
              Lucro por Categoria &amp; Pagamento
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4 space-y-5">
            {categoryBreakdown.length === 0 ? (
              <p className="text-xs text-muted-foreground py-6 text-center">
                Sem vendas no filtro atual para exibir distribuição.
              </p>
            ) : (
              <div className="space-y-3">
                {categoryBreakdown.map((cat) => (
                  <div key={cat.label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-semibold text-foreground truncate">
                        {cat.label} <span className="text-muted-foreground font-normal">({cat.count})</span>
                      </span>
                      <span className="font-bold text-emerald-500 tabular-nums shrink-0">
                        {formatBRL(cat.profit)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500"
                        style={{ width: `${cat.sharePct}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
                      <span>Fat: {formatBRL(cat.revenue)}</span>
                      <span>Margem: {cat.marginPct.toFixed(1)}%</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {paymentBreakdown.length > 0 && (
              <div className="pt-3 border-t border-border space-y-2">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  Por Forma de Pagamento
                </h4>
                <div className="space-y-1.5">
                  {paymentBreakdown.slice(0, 5).map((pm) => (
                    <div key={pm.method} className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground truncate pr-2">
                        {pm.method} ({pm.count})
                      </span>
                      <span className="font-semibold text-foreground tabular-nums">
                        {formatBRL(pm.profit)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Profit Ledger Table */}
      <Card className="border border-border bg-card shadow-none overflow-hidden">
        <CardHeader className="pb-3 border-b border-border/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-bold flex items-center gap-2">
              <FileText className="h-4 w-4 text-emerald-500" />
              Extrato de Lucro por Venda
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5">
              Detalhamento completo de custo, receita, margem e saldo de lucro a receber por venda.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar cliente ou produto..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/40 w-48 sm:w-56"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortField)}
              aria-label="Ordenar vendas"
              className="px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            >
              <option value="date">Mais recentes</option>
              <option value="profit">Maior lucro</option>
              <option value="margin">Maior margem (%)</option>
              <option value="revenue">Maior valor</option>
            </select>
          </div>
        </CardHeader>

        {filteredRows.length === 0 ? (
          <CardContent className="py-12 text-center space-y-3">
            <ShoppingBag className="h-8 w-8 text-muted-foreground mx-auto opacity-70" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                Nenhuma venda encontrada para os filtros selecionados
              </p>
              <p className="text-xs text-muted-foreground">
                Ajuste o período ou registre uma nova venda para acompanhar os lucros detalhados aqui.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              {(period !== 'all' || categoryFilter !== 'all' || statusFilter !== 'all' || searchTerm !== '') && (
                <button
                  type="button"
                  onClick={() => {
                    setPeriod('all');
                    setCategoryFilter('all');
                    setStatusFilter('all');
                    setSearchTerm('');
                  }}
                  className="px-3.5 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold transition cursor-pointer"
                >
                  Limpar Filtros
                </button>
              )}
              <Link
                to="/sales"
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition"
              >
                Abrir Vendas
              </Link>
            </div>
          </CardContent>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 border-b border-border text-muted-foreground uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="text-left font-semibold px-4 py-2.5">Data</th>
                    <th className="text-left font-semibold px-4 py-2.5">Cliente &amp; Item</th>
                    <th className="text-right font-semibold px-4 py-2.5">Custo</th>
                    <th className="text-right font-semibold px-4 py-2.5">Venda</th>
                    <th className="text-right font-semibold px-4 py-2.5">Lucro</th>
                    <th className="text-right font-semibold px-4 py-2.5">Margem</th>
                    <th className="text-right font-semibold px-4 py-2.5">Recebido / Pendente</th>
                    <th className="text-right font-semibold px-4 py-2.5">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {visibleRows.map((row) => (
                    <tr key={row.sale.id} className="hover:bg-muted/25 transition-colors">
                      <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-muted-foreground">
                        {safeFormatDate(row.saleDate, 'dd/MM/yyyy')}
                      </td>
                      <td className="px-4 py-2.5 max-w-[260px]">
                        <div className="font-semibold text-foreground truncate">{row.clientName}</div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {row.itemName} · {row.paymentMethod}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">
                        {row.missingCost ? (
                          <span className="text-amber-500 font-medium">Não inf.</span>
                        ) : (
                          formatBRL(row.buyPrice)
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums font-medium">
                        {formatBRL(row.sellPrice)}
                      </td>
                      <td
                        className={cn(
                          'px-4 py-2.5 text-right whitespace-nowrap tabular-nums font-bold',
                          row.profit > 0 ? 'text-emerald-500' : row.profit < 0 ? 'text-rose-500' : 'text-muted-foreground'
                        )}
                      >
                        {formatBRL(row.profit)}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums text-muted-foreground">
                        {row.marginPct.toFixed(1)}%
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">
                        {row.isSettled ? (
                          <span className="text-emerald-500 font-semibold">Quitada</span>
                        ) : (
                          <div>
                            <div className="text-foreground font-semibold">{formatBRL(row.receivedProfit)}</div>
                            <div className="text-[10px] text-amber-500">
                              +{formatBRL(row.pendingProfit)} a rec.
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <Link
                          to={`/guarantee/${row.sale.id}`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border hover:bg-muted text-[11px] font-medium text-foreground transition"
                          title="Abrir nota / garantia"
                        >
                          Detalhes
                          <ArrowUpRight className="h-3 w-3" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Rows */}
            <div className="md:hidden divide-y divide-border/60">
              {visibleRows.map((row) => (
                <div key={row.sale.id} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-foreground truncate">{row.clientName}</p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {row.itemName} · {safeFormatDate(row.saleDate, 'dd/MM/yy')}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={cn(
                          'font-extrabold text-sm tabular-nums block',
                          row.profit > 0 ? 'text-emerald-500' : row.profit < 0 ? 'text-rose-500' : 'text-muted-foreground'
                        )}
                      >
                        {formatBRL(row.profit)}
                      </span>
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        Margem {row.marginPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] tabular-nums">
                    <div>
                      <span className="text-muted-foreground block">Custo</span>
                      <span className="font-semibold text-foreground">
                        {row.missingCost ? 'Não inf.' : formatBRL(row.buyPrice)}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Venda</span>
                      <span className="font-semibold text-foreground">{formatBRL(row.sellPrice)}</span>
                    </div>
                    <div className="text-right">
                      <span className="text-muted-foreground block">Status</span>
                      <span className={row.isSettled ? 'font-semibold text-emerald-500' : 'font-semibold text-amber-500'}>
                        {row.isSettled ? 'Quitada' : `A rec. ${formatBRL(row.pendingProfit)}`}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {filteredRows.length > visibleRows.length && (
              <div className="p-4 border-t border-border/60 flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + 50)}
                  className="px-4 py-2 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold text-foreground transition cursor-pointer"
                >
                  Carregar mais ({filteredRows.length - visibleRows.length} restantes)
                </button>
              </div>
            )}
          </>
        )}
      </Card>

      {/* Monthly Receivables & Profit Modal */}
      {isMonthlyModalOpen &&
        (typeof document !== 'undefined' ? (
          createPortal(
            <div className="fixed inset-0 z-[220] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <div className="bg-card text-foreground border border-border rounded-2xl w-full max-w-2xl max-h-[85dvh] flex flex-col overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 duration-150">
                {/* Header */}
                <div className="px-4 py-3.5 bg-slate-900 text-white border-b border-white/10 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-emerald-500/20 text-emerald-400">
                      <Calendar className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold tracking-tight">Recebíveis &amp; Lucros por Mês</h3>
                      <p className="text-xs text-slate-300">
                        Projeção mês a mês de faturamento e lucro com base nas parcelas e vendas cadastradas
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsMonthlyModalOpen(false)}
                    className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                {/* Body Table List */}
                <div className="p-3 sm:p-4 overflow-y-auto flex-1 min-h-0 custom-scrollbar space-y-3">
                  {monthlyReceivablesBreakdown.length === 0 ? (
                    <div className="text-center py-12 text-muted-foreground text-xs">
                      Nenhuma venda ou parcela encontrada para exibir na projeção mensal.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-border overflow-x-auto custom-scrollbar">
                      <table className="w-full min-w-[440px] text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-muted/60 border-b border-border text-muted-foreground uppercase text-[10px] tracking-wider">
                            <th className="px-3 py-2.5 font-bold">Mês / Período</th>
                            <th className="px-2.5 py-2.5 font-bold text-center">Parcelas a Receber</th>
                            <th className="px-3 py-2.5 font-bold text-right">Valor Bruto a Receber</th>
                            <th className="px-3 py-2.5 font-bold text-right">Lucro a Receber</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {monthlyReceivablesBreakdown.map((row) => (
                            <tr key={row.key} className="hover:bg-muted/30 transition">
                              <td className="px-3 py-2.5 font-bold text-foreground whitespace-nowrap">
                                {row.label}
                              </td>
                              <td className="px-2.5 py-2.5 text-center text-muted-foreground tabular-nums whitespace-nowrap">
                                {row.saleCount}
                              </td>
                              <td className="px-3 py-2.5 text-right font-medium text-foreground tabular-nums whitespace-nowrap">
                                {formatBRL(row.grossReceivable)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                                {formatBRL(row.profitReceivable)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="p-3.5 bg-muted/40 border-t border-border flex items-center justify-between shrink-0">
                  <span className="text-xs text-muted-foreground">
                    Total de {monthlyReceivablesBreakdown.length} mês(es) mapeado(s).
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsMonthlyModalOpen(false)}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer"
                  >
                    Fechar
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )
        ) : null)}
    </div>
  );
}
