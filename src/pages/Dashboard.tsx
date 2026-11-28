import React, { useState, useEffect, useMemo } from 'react';
import { getBaseUrl, copyToClipboard } from '../utils/url';
import { db } from '../services/db';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DollarSign, Smartphone, ShoppingCart, TrendingUp, RefreshCw, Sparkles, Quote, Database, Coins, Package, ShieldCheck, MessageSquare, Zap, UserCheck, Check, FileCheck } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import StatCard from '../components/shared/StatCard';
import { formatBRL } from '../lib/formatCurrency';
import { format, startOfMonth, endOfMonth, eachMonthOfInterval, subMonths } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { calculateReceivablesSummary, parseLocalDate, safeFormatDate, getSaleNotifications } from '../lib/dateUtils';
import { cn } from '../lib/utils';
import { toast } from 'sonner';
import { Link } from 'react-router-dom';
import LoadingScreen from '../components/LoadingScreen';
import DollarQuoteBannerModal from '../components/DollarQuoteBannerModal';
import { useAuth } from '../types/AuthContext';
import { fetchPendingRemoteClients, dismissPendingRemoteClients } from '../services/clientLinkService';
import { notificationService } from '../services/notificationService';
import { soundService } from '../utils/sound';
import {
  getNotificationConfig,
  getInAppNotificationFeed,
  markInAppNotificationRead,
  InAppNotificationRecord,
  NotificationSettingsConfig,
} from '../services/notificationPreferences';

export default function Dashboard() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  // 1. ALL HOOKS MUST BE AT THE TOP
  const { data: tip, isLoading: loadingTip, refetch: refetchTip } = useQuery({
    queryKey: ['dailyTip'],
    queryFn: async () => {
      try {
        const response = await fetch('/api/dailytip');
        const contentType = response.headers.get('content-type');
        if (!response.ok || !contentType || !contentType.includes('application/json')) {
          return 'Mantenha seu estoque sempre atualizado e foque no atendimento personalizado para fidelizar seus clientes!';
        }
        const data = await response.json();
        return data.tip || 'Mantenha seu estoque sempre atualizado e foque no atendimento personalizado para fidelizar seus clientes!';
      } catch (error) {
        return 'A inovação é o segredo do sucesso. Esteja sempre atento às novidades do mundo mobile e games!';
      }
    },
    staleTime: 1000 * 60 * 10,
  });

  const { data: iphones = [], isLoading: isLoadingIphones, refetch: refetchIphones } = useQuery({
    queryKey: ['iphones'],
    queryFn: () => db.iphones.list(),
    staleTime: 1000 * 60 * 3,
  });

  const { data: consoles = [], isLoading: isLoadingConsoles, refetch: refetchConsoles } = useQuery({
    queryKey: ['consoles'],
    queryFn: () => db.consoles.list(),
    staleTime: 1000 * 60 * 3,
  });

  const { data: sales = [], isLoading: isLoadingSales, refetch: refetchSales } = useQuery({
    queryKey: ['sales'],
    queryFn: () => db.sales.list(),
    staleTime: 1000 * 60 * 3,
    refetchInterval: (query) => {
      const salesData = query.state.data as any[];
      if (salesData && salesData.some(s => !s.signature_data && !s.signed_at)) {
        return 30000;
      }
      return false;
    }
  });

  const { data: clients = [], isLoading: isLoadingClients, refetch: refetchClients } = useQuery({
    queryKey: ['clients'],
    queryFn: () => db.clients.list(),
    staleTime: 1000 * 60 * 5,
  });

  const { data: giftPurchases = [], refetch: refetchGiftPurchases } = useQuery({
    queryKey: ['gift_purchases'],
    queryFn: () => db.gift_purchases.list(),
    staleTime: 1000 * 60 * 5,
  });

  const { data: accessorySales = [], refetch: refetchAccessorySales } = useQuery({
    queryKey: ['accessory_sales'],
    queryFn: () => db.accessory_sales.list(),
    staleTime: 1000 * 60 * 5,
  });

  const { data: products = [], isLoading: isLoadingProducts, refetch: refetchProducts } = useQuery({
    queryKey: ['products'],
    queryFn: () => db.products.list(),
    staleTime: 1000 * 60 * 5,
  });

  const { data: pendingRemoteClients = [], refetch: refetchPendingRemote } = useQuery({
    queryKey: ['pendingRemote', user?.id],
    queryFn: async () => {
      try {
        return await fetchPendingRemoteClients(user?.id);
      } catch {
        return [];
      }
    },
    staleTime: 30000,
    refetchInterval: 45000,
  });

  const [isSendingAutomation, setIsSendingAutomation] = useState(false);
  const [lastSync, setLastSync] = useState<string>(() => localStorage.getItem('last_cloud_sync_ts') || '');
  const [notifConfig, setNotifConfig] = useState<NotificationSettingsConfig>(() => getNotificationConfig());
  const [notifFeed, setNotifFeed] = useState<InAppNotificationRecord[]>(() => getInAppNotificationFeed());
  const [approvingRemoteId, setApprovingRemoteId] = useState<string | null>(null);

  useEffect(() => {
    const handleSync = (e: any) => {
      if (e?.detail?.timestamp) {
        setLastSync(String(e.detail.timestamp));
      }
    };
    const handleConfigChange = (e: any) => {
      setNotifConfig(e?.detail || getNotificationConfig());
    };
    const handleFeedUpdate = (e: any) => {
      setNotifFeed(Array.isArray(e?.detail) ? e.detail : getInAppNotificationFeed());
    };
    const handleRemoteDismissed = (e: any) => {
      const dismissedIds: string[] = Array.isArray(e?.detail?.clientIds) ? e.detail.clientIds : [];
      if (dismissedIds.length > 0) {
        const dismissedSet = new Set(dismissedIds.map((v) => String(v || '').trim()).filter(Boolean));
        queryClient.setQueriesData({ queryKey: ['pendingRemote'] }, (old: any[] = []) =>
          Array.isArray(old)
            ? old.filter(
                (item: any) =>
                  !dismissedSet.has(String(item?.id || '').trim()) &&
                  !dismissedSet.has(String(item?.token_cadastro || '').trim()) &&
                  !dismissedSet.has(String(item?.token || '').trim())
              )
            : []
        );
      }
      queryClient.invalidateQueries({ queryKey: ['pendingRemote'] });
      refetchPendingRemote();
    };
    window.addEventListener('cloud_sync_completed', handleSync);
    window.addEventListener('notification_settings_updated', handleConfigChange);
    window.addEventListener('godshop_notifications_feed_updated', handleFeedUpdate);
    window.addEventListener('remote_client_dismissed', handleRemoteDismissed);
    return () => {
      window.removeEventListener('cloud_sync_completed', handleSync);
      window.removeEventListener('notification_settings_updated', handleConfigChange);
      window.removeEventListener('godshop_notifications_feed_updated', handleFeedUpdate);
      window.removeEventListener('remote_client_dismissed', handleRemoteDismissed);
    };
  }, [queryClient, refetchPendingRemote]);

  // 2. Logic and Memoized values
  const soldDeviceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of (sales || [])) {
      if (!s) continue;
      if (s.iphone_id) ids.add(s.iphone_id);
      if (s.console_id) ids.add(s.console_id);
      let saleItems = s.items;
      if (typeof saleItems === 'string') {
        try { saleItems = JSON.parse(saleItems); } catch { saleItems = []; }
      }
      if (Array.isArray(saleItems)) {
        for (const it of saleItems) {
          if (it?.id && (it.type === 'iphone' || it.type === 'console' || !it.type)) {
            ids.add(it.id);
          }
        }
      }
    }
    return ids;
  }, [sales]);

  const availableIphones = useMemo(
    () => iphones.filter(p => p.status === 'disponivel' && !soldDeviceIds.has(p.id)),
    [iphones, soldDeviceIds]
  );
  const availableConsoles = useMemo(
    () => consoles.filter(p => p.status === 'disponivel' && !soldDeviceIds.has(p.id)),
    [consoles, soldDeviceIds]
  );
  const availableProducts = useMemo(() => {
    const seenDeviceIds = new Set<string>([
      ...availableIphones.map(i => i.id),
      ...availableConsoles.map(c => c.id),
    ]);
    return products.filter(
      p =>
        p.status === 'disponivel' &&
        (p.stock_quantity === undefined || Number(p.stock_quantity) > 0) &&
        !seenDeviceIds.has(p.id)
    );
  }, [products, availableIphones, availableConsoles]);
  const availableCount = availableIphones.length + availableConsoles.length + availableProducts.length;
  const soldCount = sales.length;
  
  const receivablesSummary = useMemo(() => {
    return calculateReceivablesSummary(
      sales,
      (sale) => db.getProfit(sale, iphones, consoles, products)
    );
  }, [sales, iphones, consoles, products]);

  const {
    totalProfit,
    totalRevenue,
    totalReceived,
    totalRemainingBalance,
    totalReceivedProfit,
    totalPendingProfit,
  } = receivablesSummary;

  const totalStockCost = useMemo(() => {
    return availableIphones.reduce((sum, i) => sum + (Number(i.buy_price) || 0), 0) +
           availableConsoles.reduce((sum, c) => sum + (Number(c.buy_price) || 0), 0) +
           availableProducts.reduce((sum, p) => sum + (Number(p.buy_price || p.cost_price) || 0), 0);
  }, [availableIphones, availableConsoles, availableProducts]);
  const signedSales = useMemo(() => sales.filter(s => s.signature_data || s.signed_at).length, [sales]);
  const pendingSales = sales.length - signedSales;
  const signatureRate = sales.length ? (signedSales / sales.length) * 100 : 0;

  const profitPreview = useMemo(() => {
    return sales.slice(0, 3).map(sale => {
      let label = 'Venda';
      if (sale.items && Array.isArray(sale.items) && sale.items.length > 0) {
        label = sale.items.map((it: any) => it.name).join(' + ');
      } else if (sale.iphone_id) {
        const item = iphones.find(i => i.id === sale.iphone_id);
        label = item ? `${item.model} ${item.storage}` : 'iPhone';
      } else if (sale.console_id) {
        const item = consoles.find(c => c.id === sale.console_id);
        label = item ? `${item.model} ${item.version}` : 'Console';
      } else if (sale.product_id) {
        const item = products.find(p => p.id === sale.product_id);
        label = item ? item.name : 'Produto';
      } else if (sale.item_name) {
        label = sale.item_name;
      }
      const client = clients.find(c => c.id === sale.client_id);
      const clientDisplay = client ? `${client.name.split(' ')[0]} (${label})` : label;
      return {
        label: clientDisplay,
        value: formatBRL(db.getProfit(sale, iphones, consoles, products)),
        sublabel: safeFormatDate(sale.sale_date, 'dd/MM')
      };
    });
  }, [sales, iphones, consoles, products, clients]);

  const revenuePreview = useMemo(() => {
    return sales.slice(0, 3).map(sale => {
      let label = 'Venda';
      if (sale.items && Array.isArray(sale.items) && sale.items.length > 0) {
        label = sale.items.map((it: any) => it.name).join(' + ');
      } else if (sale.iphone_id) {
        const item = iphones.find(i => i.id === sale.iphone_id);
        label = item ? `${item.model} ${item.storage}` : 'iPhone';
      } else if (sale.console_id) {
        const item = consoles.find(c => c.id === sale.console_id);
        label = item ? `${item.model} ${item.version}` : 'Console';
      } else if (sale.product_id) {
        const item = products.find(p => p.id === sale.product_id);
        label = item ? item.name : 'Produto';
      } else if (sale.item_name) {
        label = sale.item_name;
      }
      const client = clients.find(c => c.id === sale.client_id);
      const clientDisplay = client ? `${client.name.split(' ')[0]} (${label})` : label;
      return {
        label: clientDisplay,
        value: formatBRL(Number(sale.sell_price) || 0),
        sublabel: safeFormatDate(sale.sale_date, 'dd/MM')
      };
    });
  }, [sales, iphones, consoles, products, clients]);

  const stockCostPreview = useMemo(() => {
    const items = [
      ...availableIphones.map(i => ({ label: i.model, price: Number(i.buy_price) || 0, sublabel: i.storage || '' })),
      ...availableConsoles.map(c => ({ label: c.model, price: Number(c.buy_price) || 0, sublabel: c.version || '' })),
      ...availableProducts.map(p => ({ label: p.name, price: Number(p.buy_price || p.cost_price) || 0, sublabel: p.category || 'Produto' })),
    ];
    return items
      .sort((a, b) => b.price - a.price)
      .slice(0, 3)
      .map(item => ({
        label: item.label,
        value: formatBRL(item.price),
        sublabel: item.sublabel
      }));
  }, [availableIphones, availableConsoles, availableProducts]);

  const salesPreview = useMemo(() => {
    return sales.slice(0, 3).map(sale => {
      let label = 'Venda';
      if (sale.items && Array.isArray(sale.items) && sale.items.length > 0) {
        label = sale.items.map((it: any) => it.name).join(' + ');
      } else if (sale.iphone_id) {
        const item = iphones.find(i => i.id === sale.iphone_id);
        label = item ? `${item.model}` : 'iPhone';
      } else if (sale.console_id) {
        const item = consoles.find(c => c.id === sale.console_id);
        label = item ? `${item.model}` : 'Console';
      } else if (sale.product_id) {
        const item = products.find(p => p.id === sale.product_id);
        label = item ? item.name : 'Produto';
      } else if (sale.item_name) {
        label = sale.item_name;
      }
      const client = clients.find(c => c.id === sale.client_id);
      const clientDisplay = client ? `${client.name.split(' ')[0]} (${label})` : label;
      return {
        label: clientDisplay,
        value: formatBRL(Number(sale.sell_price) || 0),
        sublabel: sale.payment_method
      };
    });
  }, [sales, iphones, consoles, products, clients]);

  const stockPreview = useMemo(() => {
    const items = [
      ...availableIphones.map(i => ({ label: i.model || 'Aparelho', sublabel: i.storage || '', date: i.buy_date })),
      ...availableConsoles.map(c => ({ label: c.model || 'Console', sublabel: c.version || '', date: c.buy_date })),
      ...availableProducts.map(p => ({ label: p.name || 'Produto', sublabel: `${p.stock_quantity ?? 1} un.`, date: p.created_at })),
    ];
    return items
      .sort((a, b) => parseLocalDate(b.date).getTime() - parseLocalDate(a.date).getTime())
      .slice(0, 3)
      .map(item => ({
        label: item.label,
        value: 'Disponível',
        sublabel: item.sublabel
      }));
  }, [availableIphones, availableConsoles, availableProducts]);

  const avgProfitPreview = useMemo(() => {
    const models = Array.from(new Set([...iphones, ...consoles].map(i => i.model).filter(Boolean)));
    return models
      .map(model => {
        const modelSales = sales.filter(s => {
          const item = s.iphone_id ? iphones.find(i => i.id === s.iphone_id) : consoles.find(c => c.id === s.console_id);
          return item?.model === model;
        });
        if (modelSales.length === 0) return null;
        const profit = modelSales.reduce((sum, s) => {
          const p = db.getProfit(s, iphones, consoles, products);
          return sum + (isNaN(p) ? 0 : p);
        }, 0);
        return { model, avg: profit / modelSales.length };
      })
      .filter((item): item is { model: string; avg: number } => item !== null && !isNaN(item.avg))
      .sort((a, b) => b.avg - a.avg)
      .slice(0, 3)
      .map(item => ({
        label: item.model,
        value: formatBRL(item.avg),
        sublabel: 'Média por modelo'
      }));
  }, [iphones, consoles, products, sales]);

  const monthlyData = useMemo(() => {
    try {
      const now = new Date();
      const months = eachMonthOfInterval({
        start: subMonths(startOfMonth(now), 5),
        end: startOfMonth(now),
      });

      return months.map(month => {
        const monthStart = startOfMonth(month);
        const monthEnd = endOfMonth(month);
        const monthSales = (sales || []).filter(s => {
          if (!s || !s.sale_date) return false;
          const d = parseLocalDate(s.sale_date);
          return !isNaN(d.getTime()) && d >= monthStart && d <= monthEnd;
        });
        const profit = monthSales.reduce((sum, sale) => {
          const p = db.getProfit(sale, iphones, consoles, products);
          return sum + (isNaN(p) ? 0 : p);
        }, 0);
        return {
          name: safeFormatDate(month, 'MMM', { locale: ptBR }),
          lucro: isNaN(profit) ? 0 : profit,
        };
      });
    } catch (e) {
      return [];
    }
  }, [sales, iphones, consoles, products]);

  const allNotificationsList = useMemo(() => {
    return getSaleNotifications(sales || [], clients || [], iphones || [], consoles || []);
  }, [sales, clients, iphones, consoles]);

  const advanceDaysWindow = Number.isFinite(notifConfig.advanceDays) ? notifConfig.advanceDays : 2;
  const dueBillingAlerts = useMemo(
    () => (notifConfig.notifyBilling ? allNotificationsList.filter(n => n.daysDiff <= advanceDaysWindow) : []),
    [allNotificationsList, advanceDaysWindow, notifConfig.notifyBilling]
  );
  const pendingNotifCount = dueBillingAlerts.length;
  const upcomingInstallments = allNotificationsList.slice(0, 3);
  const unreadRegistrationAlerts = useMemo(
    () => notifFeed.filter(f => !f.read && (f.category === 'client' || f.category === 'remote_client')),
    [notifFeed]
  );
  const unreadSignatureAlerts = useMemo(
    () => notifFeed.filter(f => !f.read && f.category === 'signature'),
    [notifFeed]
  );

  // 3. EVENT HANDLERS
  const handleQuickApproveRemote = async (remoteClient: any) => {
    if (!remoteClient?.id) return;
    setApprovingRemoteId(remoteClient.id);
    try {
      const { id: remoteId, created_at, ...cleanClient } = remoteClient;
      const tokensToDismiss = [remoteId, remoteClient.token_cadastro, remoteClient.token].filter(Boolean) as string[];
      await queryClient.cancelQueries({ queryKey: ['pendingRemote'] });
      queryClient.setQueriesData({ queryKey: ['pendingRemote'] }, (old: any[] = []) =>
        Array.isArray(old) ? old.filter((item: any) => item?.id !== remoteId) : []
      );

      await dismissPendingRemoteClients(user?.id || 'admin', [remoteId], tokensToDismiss);
      const created = await db.clients.create(cleanClient);
      try {
        if (created?.id) {
          const localCreated: string[] = JSON.parse(sessionStorage.getItem('godshop_local_created_client_ids') || '[]');
          sessionStorage.setItem('godshop_local_created_client_ids', JSON.stringify([...localCreated, created.id].slice(-100)));
        }
      } catch {}

      queryClient.invalidateQueries({ queryKey: ['clients'] });
      queryClient.invalidateQueries({ queryKey: ['pendingRemote'] });

      const cfg = getNotificationConfig();
      if (cfg.soundEnabled) {
        soundService.playSuccessBeep();
      }
      await notificationService.scheduleLocalNotification(
        'Cadastro Confirmado pelo Dashboard!',
        `${remoteClient.name || 'Cliente'} foi confirmado e salvo com sucesso.`,
        {
          category: 'client',
          route: '/clients',
          clientName: remoteClient.name,
          clientPhone: remoteClient.phone,
          skipSound: true,
        }
      );

      toast.success(`Cadastro de ${remoteClient.name} confirmado e sincronizado!`);
    } catch (err: any) {
      toast.error('Erro ao confirmar cadastro: ' + (err?.message || 'Tente novamente'));
    } finally {
      setApprovingRemoteId(null);
    }
  };

  const handleRefreshAll = async () => {
    const toastId = toast.loading('Sincronizando dados...');
    try {
      // Pull latest from Cloud Server (essential for paired devices)
      await db.pullFromCloud();
      
      // Refresh all local queries
      await Promise.all([
        refetchIphones(),
        refetchConsoles(),
        refetchSales(),
        refetchClients(),
        refetchGiftPurchases(),
        refetchAccessorySales(),
        refetchPendingRemote(),
        refetchTip(),
        queryClient.invalidateQueries({ queryKey: ['dollarQuoteDetails'] }),
        queryClient.invalidateQueries({ queryKey: ['dollarRate'] })
      ]);
      
      toast.success('Dados atualizados!', { id: toastId });
    } catch (e) {
      toast.error('Erro ao atualizar dados.', { id: toastId });
    }
  };

  const handleTriggerAutomations = async () => {
    const items = allNotificationsList.filter(n => n.daysDiff <= advanceDaysWindow);
    if (items.length === 0) {
      toast.info('Não há automações pendentes para disparar no momento! 🎉');
      return;
    }

    const webhookUrl = localStorage.getItem('auto_webhook_url') || '';
    const webhookToken = localStorage.getItem('auto_webhook_token') || '';
    const isWebhookEnabled = localStorage.getItem('auto_webhook_enabled') === 'true';

    const t3 = localStorage.getItem('auto_template_3_days') || "Olá, {cliente}! 😊 Aqui é a Karen, assistente virtual da GODSHOP. (Esta é uma mensagem automática)\n\nPassando para lembrar que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) vence no dia {vencimento}.\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\nChave Pix (Celular/Telefone): 13036942637\nNome: Kaleb dos Santos Gonçalves\n\nCaso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos à disposição! 🤍";
    const t0 = localStorage.getItem('auto_template_day_of') || "Olá, {cliente}! 😊 Aqui é a Karen, assistente virtual da GODSHOP. (Esta é uma mensagem automática)\n\nPassando para lembrar que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) vence hoje ({vencimento}).\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\nChave Pix (Celular/Telefone): 13036942637\nNome: Kaleb dos Santos Gonçalves\n\nCaso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos à disposição! 🤍";
    const tOverdue = localStorage.getItem('auto_template_overdue') || "Olá, {cliente}! 😊 Aqui é a Karen, assistente virtual da GODSHOP. (Esta é uma mensagem automática)\n\nNotamos que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) venceu em {vencimento} e está pendente.\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\nChave Pix (Celular/Telefone): 13036942637\nNome: Kaleb dos Santos Gonçalves\n\nCaso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos aqui! 🤍";

    setIsSendingAutomation(true);
    const toastId = toast.loading(`Disparando automação para ${items.length} cobrança(s)...`);

    let successCount = 0;
    const useWebhook = isWebhookEnabled && Boolean(webhookUrl.trim());

    for (const item of items) {
      if (!item.clientPhone) continue;

      let tmpl = t0;
      if (item.daysDiff > 0) tmpl = t3;
      else if (item.daysDiff < 0) tmpl = tOverdue;

      const dueDateObj = typeof item.dueDate === 'string' ? parseLocalDate(item.dueDate) : item.dueDate;
      const formattedDueDate = format(dueDateObj, 'dd/MM/yyyy');
      const absDays = Math.abs(item.daysDiff);

      const attendantName = localStorage.getItem('auto_attendant_name') || 'Karen';
      const pixInfo = localStorage.getItem('auto_pix_info') || 'Chave Pix (Celular/Telefone): 13036942637\nNome: Kaleb dos Santos Gonçalves';

      let text = tmpl
        .replace(/{cliente}/g, item.clientName)
        .replace(/{aparelho}/g, item.itemName)
        .replace(/{parcela}/g, String(item.installmentIndex))
        .replace(/{valor}/g, formatBRL(item.expectedAmount))
        .replace(/{vencimento}/g, formattedDueDate)
        .replace(/{dias_atraso}/g, String(absDays))
        .replace(/{dias}/g, String(absDays))
        .replace(/{atendente}/g, attendantName)
        .replace(/{pix}/g, pixInfo);

      if (item.daysDiff > 0) {
        if (item.daysDiff === 1) text = text.replace(/em 3 dias|in 3 dias|há 3 dias|em 2 dias/gi, 'amanhã');
        else if (item.daysDiff === 2) text = text.replace(/em 3 dias|in 3 dias|há 3 dias/gi, 'em 2 dias');
      }

      if (useWebhook) {
        try {
          const res = await fetch(webhookUrl.trim(), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(webhookToken ? { 'Authorization': `Bearer ${webhookToken}` } : {})
            },
            body: JSON.stringify({
              phone: item.clientPhone,
              message: text,
              clientName: item.clientName,
              itemName: item.itemName,
              installmentIndex: item.installmentIndex,
              expectedAmount: item.expectedAmount,
              dueDate: format(dueDateObj, 'yyyy-MM-dd')
            })
          });
          if (res.ok) successCount++;
          else {
            const url = `https://api.whatsapp.com/send?phone=${item.clientPhone}&text=${encodeURIComponent(text)}`;
            window.open(url, '_blank');
            successCount++;
          }
        } catch (e) {
          const url = `https://api.whatsapp.com/send?phone=${item.clientPhone}&text=${encodeURIComponent(text)}`;
          window.open(url, '_blank');
          successCount++;
        }
      } else {
        const url = `https://api.whatsapp.com/send?phone=${item.clientPhone}&text=${encodeURIComponent(text)}`;
        window.open(url, '_blank');
        successCount++;
      }
    }

    setIsSendingAutomation(false);
    if (useWebhook) {
      toast.success(`🚀 Automação concluída! ${successCount} cobrança(s) enviada(s) via Webhook.`, { id: toastId });
    } else {
      toast.success(`📱 Automação acionada! Abriu ${successCount} conversa(s) no WhatsApp Web.`, { id: toastId });
    }
  };

  // 4. CONDITIONAL RENDER (AFTER ALL HOOKS)
  if ((isLoadingIphones || isLoadingSales || isLoadingConsoles || isLoadingClients) && iphones.length === 0 && sales.length === 0 && consoles.length === 0) {
    return <LoadingScreen message="Carregando Dashboard..." />;
  }

  return (
    <div className="space-y-6 animate-slide-up">

      {/* Modal / Card Cotação do Dólar no topo do Dashboard */}
      <DollarQuoteBannerModal />

      {/* Banner de Dica Premium */}
      <div className="relative group overflow-hidden rounded-2xl border border-white/10 bg-white/5 backdrop-blur-md p-4 sm:p-6 shadow-2xl transition-all duration-500 hover:bg-white/10">
        <div className="absolute -right-10 -top-10 h-32 w-32 bg-primary/20 blur-[60px] transition-all duration-700 group-hover:bg-primary/30"></div>
        <div className="absolute -left-10 -bottom-10 h-32 w-32 bg-primary/10 blur-[60px] transition-all duration-700 group-hover:bg-primary/20"></div>
        
        <div className="relative flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-4">
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <div className="flex items-center gap-2">
                  <span className="h-[1px] w-4 bg-primary/50"></span>
                  <span className="text-[10px] font-black tracking-[0.2em] text-primary uppercase opacity-80">Insight Empreendedor</span>
                </div>
                {lastSync && (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20">
                    <Database className="h-3 w-3 text-emerald-500" />
                    <span className="text-[9px] font-bold text-emerald-500 uppercase tracking-wider">
                      Sincronizado: {safeFormatDate(Number(lastSync), 'HH:mm:ss')}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={handleTriggerAutomations}
                  disabled={isSendingAutomation}
                  className="relative p-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-full transition-all duration-300 active:scale-90 flex items-center justify-center shadow-md shadow-emerald-950/40 cursor-pointer disabled:opacity-50 border border-emerald-400/20"
                  title="Disparar Automação de Cobrança WhatsApp"
                >
                  <Zap className="h-4 w-4 text-amber-300 animate-pulse" />
                  {pendingNotifCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] px-1 bg-red-500 text-white text-[9px] font-black rounded-full items-center justify-center border border-zinc-950">
                      {pendingNotifCount}
                    </span>
                  )}
                </button>
                <Link
                  to="/settings?tab=automacao"
                  className="p-1.5 hover:bg-white/10 rounded-full transition-all duration-300 text-emerald-400 hover:text-emerald-300 flex items-center justify-center"
                  title="Configurações de Automação"
                >
                  <MessageSquare className="h-4 w-4" />
                </Link>
                <button 
                  onClick={async () => {
                    const toastId = toast.loading('Sincronizando todas as assinaturas...');
                    try {
                      await queryClient.invalidateQueries({ queryKey: ['sales'] });
                      await refetchSales();
                      toast.success('Assinaturas sincronizadas com o servidor!', { id: toastId });
                    } catch (e) {
                      toast.error('Erro ao sincronizar.', { id: toastId });
                    }
                  }} 
                  disabled={isLoadingSales}
                  className="p-1.5 hover:bg-white/10 rounded-full transition-all duration-300 disabled:opacity-50 active:scale-90"
                  title="Sincronizar assinaturas agora"
                >
                  <ShieldCheck className={cn("h-4 w-4 text-emerald-500", isLoadingSales && "animate-pulse")} />
                </button>
                <button 
                  onClick={handleRefreshAll} 
                  disabled={isLoadingSales}
                  className="p-1.5 hover:bg-white/10 rounded-full transition-all duration-300 disabled:opacity-50 active:scale-90"
                  title="Atualizar tudo"
                >
                  <RefreshCw className={cn("h-4 w-4 text-primary", (isLoadingSales || isLoadingIphones) && "animate-spin")} />
                </button>
                <button 
                  onClick={() => refetchTip()} 
                  disabled={loadingTip}
                  className="p-1.5 hover:bg-white/10 rounded-full transition-all duration-300 disabled:opacity-50 active:scale-90"
                  title="Nova dica"
                >
                  <Sparkles className={cn("h-4 w-4 text-muted-foreground/60 hover:text-amber-500", loadingTip && "animate-pulse")} />
                </button>
              </div>
            </div>

            <div className="relative">
              <Quote className="absolute -left-2 -top-2 h-8 w-8 text-primary/10 -z-10 rotate-12" />
              {loadingTip ? (
                <div className="space-y-2 py-1">
                  <div className="h-3 bg-white/10 animate-pulse rounded-full w-full"></div>
                  <div className="h-3 bg-white/10 animate-pulse rounded-full w-2/3"></div>
                </div>
              ) : (
                <p className="text-sm sm:text-base font-medium text-foreground/90 italic leading-relaxed pl-1">
                  {tip}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
      
      {/* Faixa imediata de Assinaturas Feitas no topo do Dashboard */}
      {notifConfig.dashboardNotificationsEnabled && unreadSignatureAlerts.length > 0 && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <FileCheck className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-foreground truncate">
                {unreadSignatureAlerts.length === 1
                  ? `${unreadSignatureAlerts[0].title}: ${unreadSignatureAlerts[0].clientName || 'Cliente'}`
                  : `${unreadSignatureAlerts.length} nova(s) assinatura(s) concluída(s)!`}
              </p>
              <p className="text-[11px] text-muted-foreground truncate">
                {unreadSignatureAlerts[0]?.body}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => unreadSignatureAlerts.forEach((a) => markInAppNotificationRead(a.id))}
              className="px-3 py-2 rounded-lg border border-amber-500/30 bg-background/60 hover:bg-background text-xs font-semibold transition cursor-pointer"
            >
              Marcar como lida
            </button>
            <Link
              to="/sales"
              onClick={() => unreadSignatureAlerts.forEach((a) => markInAppNotificationRead(a.id))}
              className="px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold transition"
            >
              Ver Vendas
            </Link>
          </div>
        </div>
      )}

      {/* Faixa imediata de Notificações de Cadastro no topo do Dashboard */}
      {notifConfig.dashboardNotificationsEnabled && (pendingRemoteClients.length > 0 || unreadRegistrationAlerts.length > 0) && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <UserCheck className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-foreground truncate">
                {pendingRemoteClients.length > 0
                  ? `${pendingRemoteClients.length} cadastro(s) remoto(s) aguardando confirmação (${pendingRemoteClients.map((c: any) => c.name).slice(0, 2).join(', ')})`
                  : `${unreadRegistrationAlerts.length} novo(s) cadastro(s) registrado(s): ${unreadRegistrationAlerts[0]?.clientName || unreadRegistrationAlerts[0]?.title}`}
              </p>
              <p className="text-[11px] text-muted-foreground truncate">
                {pendingRemoteClients.length > 0
                  ? 'Clique em Confirmar para homologar imediatamente ou revise os dados.'
                  : unreadRegistrationAlerts[0]?.body}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {pendingRemoteClients.length > 0 ? (
              <button
                type="button"
                disabled={approvingRemoteId === pendingRemoteClients[0].id}
                onClick={() => handleQuickApproveRemote(pendingRemoteClients[0])}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {approvingRemoteId === pendingRemoteClients[0].id ? 'Confirmando...' : 'Confirmar Cadastro'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => unreadRegistrationAlerts.forEach((a) => markInAppNotificationRead(a.id))}
                className="px-3 py-2 rounded-lg border border-emerald-500/30 bg-background/60 hover:bg-background text-xs font-semibold transition cursor-pointer"
              >
                Marcar como lida
              </button>
            )}
            <Link
              to="/clients"
              className="px-3 py-2 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold transition"
            >
              Abrir Clientes
            </Link>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-3 2xl:grid-cols-6 gap-4 sm:gap-5">
        <StatCard title="Lucro Total" value={formatBRL(totalProfit)} icon={DollarSign} color="green" preview={profitPreview} />
        <StatCard title="Faturamento Bruto" value={formatBRL(totalRevenue)} icon={Coins} color="primary" preview={revenuePreview} />
        <StatCard title="Vendas Realizadas" value={soldCount} icon={ShoppingCart} color="primary" preview={salesPreview} />
        <StatCard title="Em Estoque" value={availableCount} icon={Smartphone} color="yellow" preview={stockPreview} />
        <StatCard title="Custo de Estoque" value={formatBRL(totalStockCost)} icon={Package} color="yellow" preview={stockCostPreview} />
        <StatCard title="Lucro Médio" value={formatBRL(sales.length ? totalProfit / sales.length : 0)} icon={TrendingUp} color="primary" preview={avgProfitPreview} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-1 border-none shadow-xl bg-background/60 backdrop-blur-md">
          <CardHeader>
            <CardTitle className="text-lg font-bold flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-primary" />
              Detalhamento de Faturamento
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              <div className="flex justify-between items-center p-3 rounded-lg bg-primary/5 border border-primary/10">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Faturamento Bruto</span>
                  <span className="text-sm font-medium">Total Geral de Vendas</span>
                </div>
                <span className="text-lg font-bold text-primary">{formatBRL(totalRevenue)}</span>
              </div>

              <div className="flex justify-between items-center p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/10">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Total Recebido</span>
                  <span className="text-sm font-medium">Entradas + Parcelas Pagas</span>
                </div>
                <span className="text-lg font-bold text-emerald-600">{formatBRL(totalReceived)}</span>
              </div>

              <div className="flex justify-between items-center p-3 rounded-lg bg-amber-500/5 border border-amber-500/10">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Saldo Pendente</span>
                  <span className="text-sm font-medium">A Receber em Parcelas (Bruto)</span>
                </div>
                <span className="text-lg font-bold text-amber-600">{formatBRL(totalRemainingBalance)}</span>
              </div>

              <div className="flex justify-between items-center p-3 rounded-lg bg-sky-500/5 border border-sky-500/15">
                <div className="flex flex-col pr-2">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Lucro a Receber</span>
                  <span className="text-sm font-medium">Parcelas do Lucro Total</span>
                  <span className="text-[11px] text-muted-foreground mt-0.5">
                    Lucro já recebido: <strong className="text-emerald-600">{formatBRL(totalReceivedProfit)}</strong>
                  </span>
                </div>
                <span className="text-lg font-bold text-sky-500 shrink-0">{formatBRL(totalPendingProfit)}</span>
              </div>

              <div className="pt-2 mt-2 border-t space-y-1">
                <p className="text-[10px] text-muted-foreground italic">
                  * Faturamento Bruto = Soma do preço de venda de todos os itens.
                </p>
                <p className="text-[10px] text-muted-foreground italic">
                  * O Lucro é calculado subtraindo o preço de compra do preço de venda.
                </p>
                <p className="text-[10px] text-muted-foreground italic">
                  * Lucro a Receber = Fração correspondente apenas ao seu lucro nas parcelas pendentes (sem o bruto).
                </p>
              </div>

              {upcomingInstallments.length > 0 && (
                <div className="pt-3 border-t">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest">Cobranças WhatsApp:</h4>
                    <Link to="/settings?tab=automacao" className="text-[9px] text-primary font-bold hover:underline">
                      Ver tudo →
                    </Link>
                  </div>
                  <div className="space-y-2 max-h-[160px] overflow-y-auto pr-1 custom-scrollbar">
                    {upcomingInstallments.map((inst) => {
                      let diffLabel = '';
                      let diffClass = '';
                      if (inst.daysDiff === 0) {
                        diffLabel = 'Hoje';
                        diffClass = 'text-amber-500 font-bold';
                      } else if (inst.daysDiff === 1) {
                        diffLabel = 'Amanhã';
                        diffClass = 'text-blue-400 font-medium';
                      } else if (inst.daysDiff < 0) {
                        diffLabel = `Atrasada ${Math.abs(inst.daysDiff)}d`;
                        diffClass = 'text-rose-500 font-bold animate-pulse';
                      } else {
                        diffLabel = `Em ${inst.daysDiff}d`;
                        diffClass = 'text-muted-foreground';
                      }

                      const attendantName = localStorage.getItem('auto_attendant_name') || 'Karen';
                      const pixInfo = localStorage.getItem('auto_pix_info') || 'Chave Pix (Celular/Telefone): 13036942637\nNome: Kaleb dos Santos Gonçalves';

                      return (
                        <div key={inst.id} className="flex items-center justify-between p-2 rounded bg-muted/30 border border-border/50 text-xs">
                          <div className="flex flex-col min-w-0 flex-1 pr-2">
                            <span className="font-bold truncate">{inst.clientName}</span>
                            <span className="text-[10px] text-muted-foreground truncate">
                              {inst.installmentIndex}ª Parc. • {formatBRL(inst.expectedAmount)} • {inst.itemName}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={cn("text-[10px] uppercase", diffClass)}>
                              {diffLabel}
                            </span>
                            {inst.clientPhone ? (
                              <a
                                href={`https://api.whatsapp.com/send?phone=${inst.clientPhone}&text=${encodeURIComponent(
                                  `Olá, *${inst.clientName}*! 😊 Aqui é a *${attendantName}*, assistente virtual da *GODSHOP*. (Esta é uma mensagem automática)\n\nPassando para lembrar que a *${inst.installmentIndex}ª Parcela* de *${formatBRL(inst.expectedAmount)}* referente à compra do *${inst.itemName}* ` +
                                  (inst.daysDiff === 0 ? "vence *HOJE*!" : inst.daysDiff === 1 ? "vence *AMANHÃ*!" : inst.daysDiff === 2 ? "vence em *2 DIAS*!" : inst.daysDiff === 3 ? "vence em *3 DIAS*!" : inst.daysDiff === -1 ? "venceu *ONTEM*. Caso já tenha pago, favor desconsiderar." : inst.daysDiff === -2 ? "venceu há *2 DIAS*. Caso já tenha pago, favor desconsiderar." : inst.daysDiff === -3 ? "venceu há *3 DIAS*. Caso já tenha pago, favor desconsiderar." : `venceu em ${safeFormatDate(inst.dueDate, 'dd/MM/yyyy')}. Caso já tenha pago, favor desconsiderar.`) +
                                  `\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n*${pixInfo}*\n\nCaso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos à disposição! 🤍`
                                )}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded transition-colors flex items-center justify-center"
                                title="Enviar lembrete via WhatsApp"
                              >
                                <MessageSquare className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="text-[10px] text-muted-foreground select-none" title="Sem telefone cadastrado">
                                S/ Tel
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-1 border-none shadow-xl bg-background/60 backdrop-blur-md">
          <CardHeader>
            <CardTitle className="text-lg font-bold flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-500" />
              Análise de Assinaturas
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              <div className="flex justify-between items-center p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/10">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Notas Assinadas</span>
                  <span className="text-sm font-medium">Contratos Garantidos</span>
                </div>
                <span className="text-lg font-bold text-emerald-600">{signedSales}</span>
              </div>

              <div className="flex justify-between items-center p-3 rounded-lg bg-amber-500/5 border border-amber-500/10">
                <div className="flex flex-col">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Pendentes</span>
                  <span className="text-sm font-medium">Aguardando Assinatura</span>
                </div>
                <span className="text-lg font-bold text-amber-600">{pendingSales}</span>
              </div>

              <div className="pt-2">
                <div className="flex justify-between text-xs font-medium mb-1.5">
                  <span className="text-muted-foreground">Taxa de Formalização</span>
                  <span className="text-emerald-600">{signatureRate.toFixed(1)}%</span>
                </div>
                <div className="w-full bg-muted h-2 rounded-full overflow-hidden">
                  <div 
                    className="bg-emerald-500 h-full rounded-full transition-all duration-500"
                    style={{ width: `${signatureRate}%` }}
                  ></div>
                </div>
              </div>

              <div className="pt-2 mt-2 border-t space-y-1">
                <p className="text-[10px] text-muted-foreground italic">
                  * O sistema sincroniza automaticamente assinaturas coletadas no portal público.
                </p>
                {pendingSales > 0 && (
                  <p className="text-[10px] text-amber-600 font-medium flex items-center gap-1">
                    <RefreshCw className="h-2.5 w-2.5 animate-spin" /> Verificação em tempo real ativa
                  </p>
                )}
              </div>

              {pendingSales > 0 && (
                <div className="pt-3 border-t">
                  <h4 className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mb-2">Aguardando Cliente:</h4>
                  <div className="space-y-2 max-h-[160px] overflow-y-auto pr-1 custom-scrollbar">
                    {sales.filter(s => !s.signature_data && !s.signed_at).slice(0, 5).map(sale => {
                      const client = clients.find(c => c.id === sale.client_id);
                      return (
                        <div key={sale.id} className="flex items-center justify-between p-2 rounded bg-muted/30 border border-border/50">
                          <div className="flex flex-col">
                            <span className="text-[11px] font-bold truncate max-w-[120px]">{client?.name || 'Cliente'}</span>
                            <span className="text-[9px] text-muted-foreground">{safeFormatDate(sale.sale_date, 'dd/MM')}</span>
                          </div>
                          <button 
                            onClick={async () => {
                              try {
                                const baseUrl = getBaseUrl();
                                const link = `${baseUrl}/#/assinar/${sale.id}`;
                                const success = await copyToClipboard(link);
                                if (success) {
                                  toast.success('Link de assinatura copiado!');
                                } else {
                                  toast.info(`Link de assinatura: ${link}`);
                                }
                              } catch (e) {
                                toast.error('Erro ao copiar link');
                              }
                            }}
                            className="p-1.5 hover:bg-primary/10 rounded text-primary transition-colors"
                            title="Copiar link de assinatura"
                          >
                            <Quote className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                    {pendingSales > 5 && (
                      <p className="text-[9px] text-center text-muted-foreground pt-1">
                        + {pendingSales - 5} outras pendências
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-1 border-none shadow-xl bg-background/60 backdrop-blur-md overflow-hidden">
        <CardHeader className="pb-2 border-b border-border/50 bg-muted/20">
          <CardTitle className="text-lg font-bold flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-primary" />
            Desempenho de Lucro Mensal
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-6">
          <div className="w-full min-h-[300px]">
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={monthlyData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis 
                  dataKey="name" 
                  tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }} 
                  axisLine={false}
                  tickLine={false}
                  dy={10}
                />
                <YAxis 
                  tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }} 
                  tickFormatter={(v) => `R$ ${v}`} 
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  formatter={(value: number) => [formatBRL(value), 'Lucro']}
                  contentStyle={{
                    backgroundColor: 'hsl(var(--card))',
                    border: '1px solid hsl(var(--border))',
                    borderRadius: '8px',
                    color: 'hsl(var(--card-foreground))'
                  }}
                  cursor={{ fill: 'hsl(var(--muted))' }}
                />
                <Bar dataKey="lucro" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} maxBarSize={50} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
    </div>
  </div>
);
}
