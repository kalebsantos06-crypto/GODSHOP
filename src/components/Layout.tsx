import React, { useState, useEffect, useRef, useCallback, useMemo, Suspense, lazy } from 'react';
import { Outlet, Link, useLocation } from 'react-router-dom';
import { 
  LayoutDashboard, Smartphone, ShoppingCart, Users, Truck, FileText, 
  Settings as SettingsIcon, Receipt, Gamepad2, Sun, Moon, ChevronUp, 
  User, LogIn, LogOut, X, Download, Eye, EyeOff, Tv, Gift,
  Bell, AlertCircle, AlertTriangle, Calendar, MessageSquare, ExternalLink, Check, DollarSign, Sparkles, Zap,
  BarChart3, PlusCircle, Package, ShieldCheck, ClipboardList, Archive, ShieldAlert, Sliders, Cloud, RefreshCw,
  ChevronLeft, ChevronRight, Wand2, UserCheck, Settings2, FileCheck, TrendingUp
} from 'lucide-react';
import { cn } from '../lib/utils';
import { triggerHaptic } from '../lib/haptics';
import { useAuth } from '../types/AuthContext';
import { toast } from 'sonner';
import { db } from '../services/db';
import { dispatchWebhookMessage } from '../lib/whatsappUtils';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parseLocalDate, getCalculatedInstallments, getSaleNotifications, NotificationItem } from '../lib/dateUtils';
import { addDays, addMonths, startOfDay, differenceInDays, format } from 'date-fns';
import { formatBRL } from '../lib/formatCurrency';
import { Capacitor } from '@capacitor/core';
import { checkNotificationPermission, requestNotificationPermission, openNotificationSettings, showNotification, scheduleBackgroundNotifications, isEmbeddedIframe, hasInAppNotificationFallback, authorizeInAppNotificationFallback } from '../lib/pushNotifications';
import { PlatformBridge } from '../integrations/platform';
import { safeSaveStoreSetting } from '../utils/imageStorageUtils';
const SyncDiagnosticModal = lazy(() =>
  import('./SyncDiagnosticModal').then((m) => ({ default: m.SyncDiagnosticModal }))
);
import { fetchPendingRemoteClients } from '../services/clientLinkService';
import { notificationService } from '../services/notificationService';
import {
  getNotificationConfig,
  getInAppNotificationFeed,
  markInAppNotificationRead,
  NotificationSettingsConfig,
  InAppNotificationRecord,
} from '../services/notificationPreferences';

export default function Layout() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const mainRef = useRef<HTMLDivElement>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const { user, login, signUp, logout, isAuthenticated, isOfflineMode } = useAuth();
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [showAuthPassword, setShowAuthPassword] = useState(false);
  const [isSignUpMode, setIsSignUpMode] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [activeSubMenu, setActiveSubMenu] = useState<string | null>(null);

  // Notifications state
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [notifTab, setNotifTab] = useState<'recent' | 'all'>('recent');
  const [activeFloatingNotif, setActiveFloatingNotif] = useState<NotificationItem | null>(null);
  const [activeScreenBanner, setActiveScreenBanner] = useState<InAppNotificationRecord | null>(null);
  const [notifConfig, setNotifConfig] = useState<NotificationSettingsConfig>(() => getNotificationConfig());
  const [notifFeedList, setNotifFeedList] = useState<InAppNotificationRecord[]>(() => getInAppNotificationFeed());
  const [notifPermission, setNotifPermission] = useState<string>('default');
  const [isDiagnosticOpen, setIsDiagnosticOpen] = useState(false);

  useEffect(() => {
    const syncPerm = () => {
      checkNotificationPermission().then(isGranted => {
        if (isGranted || (isEmbeddedIframe() && hasInAppNotificationFallback())) {
          setNotifPermission('granted');
        } else {
          setNotifPermission('default');
        }
      }).catch(() => {});
    };
    syncPerm();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncPerm();
    };
    window.addEventListener('focus', syncPerm);
    document.addEventListener('visibilitychange', onVisibility);

    const handleConfigUpdate = (e: any) => {
      setNotifConfig(e?.detail || getNotificationConfig());
    };
    const handleFeedUpdate = (e: any) => {
      setNotifFeedList(Array.isArray(e?.detail) ? e.detail : getInAppNotificationFeed());
    };
    window.addEventListener('notification_settings_updated', handleConfigUpdate);
    window.addEventListener('godshop_notifications_feed_updated', handleFeedUpdate);
    return () => {
      window.removeEventListener('focus', syncPerm);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('notification_settings_updated', handleConfigUpdate);
      window.removeEventListener('godshop_notifications_feed_updated', handleFeedUpdate);
    };
  }, []);
  const [isNotifGuideOpen, setIsNotifGuideOpen] = useState(false);

  // Fetch data for notifications
  const { data: salesList = [] } = useQuery({
    queryKey: ['sales'],
    queryFn: () => db.sales.list(),
    enabled: isAuthenticated,
    refetchInterval: (query) => {
      const data = query.state.data as any[] | undefined;
      if (Array.isArray(data) && data.some(s => !s.signature_data && !s.signed_at)) {
        return 20000;
      }
      return 60000;
    },
  });

  const { data: clientsList = [] } = useQuery({
    queryKey: ['clients'],
    queryFn: () => db.clients.list(),
    enabled: isAuthenticated
  });

  const { data: iphonesList = [] } = useQuery({
    queryKey: ['iphones'],
    queryFn: () => db.iphones.list(),
    enabled: isAuthenticated
  });

  const { data: consolesList = [] } = useQuery({
    queryKey: ['consoles'],
    queryFn: () => db.consoles.list(),
    enabled: isAuthenticated
  });

  const { data: pendingRemoteList = [] } = useQuery({
    queryKey: ['pendingRemote', user?.id],
    queryFn: async () => {
      try {
        return await fetchPendingRemoteClients(user?.id);
      } catch {
        return [];
      }
    },
    enabled: isAuthenticated,
    staleTime: 30000,
    refetchInterval: 45000,
  });

  // Compile notifications list using unified real-time calculation engine (memoized)
  const clientsById = useMemo(
    () => new Map<string, any>((clientsList || []).map((c: any) => [c.id, c])),
    [clientsList]
  );
  const salesById = useMemo(
    () => new Map<string, any>((salesList || []).map((s: any) => [s.id, s])),
    [salesList]
  );

  const notifications: NotificationItem[] = useMemo(
    () =>
      isAuthenticated
        ? getSaleNotifications(salesList || [], clientsList || [], iphonesList || [], consolesList || [])
        : [],
    [isAuthenticated, salesList, clientsList, iphonesList, consolesList]
  );

  // Filter notifications using configured advance days (default 2 days)
  const advanceDaysWindow = Number.isFinite(notifConfig.advanceDays) ? notifConfig.advanceDays : 2;
  const recentNotifications = useMemo(
    () => (notifConfig.notifyBilling ? notifications.filter(n => n.daysDiff <= advanceDaysWindow) : []),
    [notifConfig.notifyBilling, notifications, advanceDaysWindow]
  );
  const allNotifications = notifications;
  const unreadRegistrationFeed = useMemo(
    () =>
      notifFeedList.filter(
        (f) => !f.read && (f.category === 'client' || f.category === 'remote_client' || f.category === 'signature')
      ),
    [notifFeedList]
  );
  const badgeCount = recentNotifications.length + pendingRemoteList.length + unreadRegistrationFeed.length;

  const { layoutAttendantName, layoutPixInfo } = useMemo(
    () => ({
      layoutAttendantName: localStorage.getItem('auto_attendant_name') || 'Karen',
      layoutPixInfo:
        localStorage.getItem('auto_pix_info') ||
        'Chave Pix (Celular/Telefone): 13036942637\nNome: Kaleb dos Santos Gonçalves',
    }),
    []
  );

  const [isSyncingCloud, setIsSyncingCloud] = useState(false);

  useEffect(() => {
    const handleSyncEvent = () => {
      // Refresh UI state when background sync finishes
    };
    window.addEventListener('cloud_sync_completed', handleSyncEvent);
    return () => window.removeEventListener('cloud_sync_completed', handleSyncEvent);
  }, []);

  const handleManualSync = async () => {
    if (isSyncingCloud) return;
    setIsSyncingCloud(true);
    triggerHaptic();
    const toastId = toast.loading('Sincronizando dados com a nuvem...');
    try {
      const pullRes = await db.pullFromCloud();
      const pushRes = await db.pushToCloud();
      queryClient.invalidateQueries();
      toast.dismiss(toastId);
      if (pullRes.success || pushRes.success) {
        toast.success('Dispositivos 100% sincronizados! ☁️', {
          description: 'Seus dados (iPhones, vendas, clientes e ajustes) foram sincronizados entre PC, Notebook e Celular.'
        });
      } else {
        toast.info('Dados sincronizados localmente e na nuvem.');
      }
    } catch (e: any) {
      toast.dismiss(toastId);
      toast.error('Erro na sincronização: ' + (e?.message || 'Falha de rede'));
    } finally {
      setIsSyncingCloud(false);
    }
  };

  const processNativeNotifications = async () => {
    const cfg = getNotificationConfig();
    if (!cfg.enabled || !cfg.notifyBilling) return;
    const isGranted = await checkNotificationPermission();
    if (!isGranted) return;

    try {
      const alreadySent = JSON.parse(localStorage.getItem('godshop_sent_push_alerts') || '[]');
      const newSent = [...alreadySent];
      let updated = false;

      for (const n of recentNotifications) {
        if (!alreadySent.includes(n.id)) {
          let msg = `A ${n.installmentIndex}ª parcela de ${formatBRL(n.expectedAmount)} do item ${n.itemName} `;
          if (n.daysDiff === 0) msg += "vence HOJE!";
          else if (n.daysDiff === 1) msg += "vence AMANHÃ!";
          else if (n.daysDiff === 2) msg += "vence em 2 dias!";
          else if (n.daysDiff === 3) msg += "vence em 3 dias!";
          else if (n.daysDiff === -1) msg += "venceu ONTEM!";
          else if (n.daysDiff === -2) msg += "venceu há 2 dias!";
          else if (n.daysDiff === -3) msg += "venceu há 3 dias!";
          else msg += `vence em ${n.daysDiff} dias!`;

          await showNotification({
            id: Math.floor(Math.random() * 1000000) + 1, // Capacitor requires numerical IDs
            title: `GODSHOP: ${n.clientName}`,
            body: msg
          });
          newSent.push(n.id);
          updated = true;
        }
      }

      if (updated) {
        localStorage.setItem('godshop_sent_push_alerts', JSON.stringify(newSent));
      }
      
      // Background scheduling for future dates
      if (allNotifications.length > 0) {
        await scheduleBackgroundNotifications(allNotifications);
      }
    } catch (e) {
      console.error('Error triggering native push notification:', e);
    }
  };

  // Request native phone push permission
  const requestPushPermission = async () => {
    try {
      const status = await requestNotificationPermission();
      setNotifPermission(status);
      
      if (status === 'granted') {
        localStorage.setItem('godshop_notif_force_enabled', 'true');
        toast.success('Notificações nativas ativadas! 🔔');
        
        await showNotification({
          id: 99999,
          title: "GODSHOP Ativado ⚡",
          body: "Você agora receberá alertas diretamente na barra de notificações do seu dispositivo!"
        });

        // Trigger right now so they see them immediately
        await processNativeNotifications();
      } else if (Capacitor.isNativePlatform()) {
        toast.info('Ative a permissão de notificações na tela de ajustes do aparelho e retorne ao app.');
        await openNotificationSettings();
      } else if (PlatformBridge.isWindows()) {
        toast.info('Abra as notificações do Windows para liberar o GODSHOP.');
        await openNotificationSettings();
      } else if (isEmbeddedIframe()) {
        authorizeInAppNotificationFallback();
        setNotifPermission('granted');
        await notificationService.scheduleLocalNotification(
          'GODSHOP • Notificações Ativadas',
          'Alertas na tela, som e Dashboard ativados no preview!',
          { category: 'system', route: '/', force: true }
        );
        toast.success('Notificações na tela, som e Dashboard ativadas!');
      } else {
        toast.info('Libere as notificações no ícone de cadeado na barra do navegador.');
      }
    } catch (error) {
      console.error('Error requesting push permission:', error);
      toast.error('Erro ao solicitar permissão de notificações.');
    }
  };

  const [isSendingAllNotif, setIsSendingAllNotif] = useState(false);

  const handleTriggerAllAutomations = async () => {
    const targetList = notifTab === 'recent' ? recentNotifications : allNotifications;
    if (targetList.length === 0) {
      toast.info('Nenhuma notificação para disparar nesta aba!');
      return;
    }

    const webhookUrl = localStorage.getItem('auto_webhook_url') || '';
    const webhookToken = localStorage.getItem('auto_webhook_token') || '';
    const isWebhookEnabled = localStorage.getItem('auto_webhook_enabled') === 'true';

    const t3 = localStorage.getItem('auto_template_3_days') || "Olá, {cliente}! 😊 Passando para lembrar que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) vence no dia {vencimento}. Se precisar do Pix da GODSHOP, estamos à disposição! 🤍";
    const t0 = localStorage.getItem('auto_template_day_of') || "Olá, {cliente}! 😊 Passando para lembrar que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) vence hoje ({vencimento}). Se precisar do Pix da GODSHOP, estamos à disposição! 🤍";
    const tOverdue = localStorage.getItem('auto_template_overdue') || "Olá, {cliente}! 😊 Notamos que a sua {parcela}ª parcela de {valor} (referente ao {aparelho}) venceu em {vencimento} e está pendente. Caso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos aqui! 🤍";

    setIsSendingAllNotif(true);
    const toastId = toast.loading(`Disparando automação para ${targetList.length} notificação(ões)...`);

    let successCount = 0;
    const useWebhook = isWebhookEnabled && Boolean(webhookUrl.trim());

    for (const item of targetList) {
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
          await dispatchWebhookMessage({
            phone: item.clientPhone,
            text,
            clientName: item.clientName,
            itemName: item.itemName,
            installmentIndex: item.installmentIndex,
            expectedAmount: item.expectedAmount,
            dueDate: format(dueDateObj, 'yyyy-MM-dd')
          });
          successCount++;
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

    setIsSendingAllNotif(false);
    if (useWebhook) {
      toast.success(`🚀 Automação concluída! ${successCount} cobrança(s) disparada(s) via Webhook.`, { id: toastId });
    } else {
      toast.success(`📱 Automação acionada! Abriu ${successCount} conversa(s) no WhatsApp Web.`, { id: toastId });
    }
  };

  // Synchronize and trigger floating system-style reminders
  useEffect(() => {
    if (isAuthenticated && recentNotifications.length > 0) {
      // 1. Native OS notification bar triggers (runs once per new ID)
      processNativeNotifications();

      // 2. Beautiful floating system island popup on page load
      if (notifConfig.floatingPopupEnabled) {
        const sessionSeen = JSON.parse(sessionStorage.getItem('godshop_session_seen_alerts') || '[]');
        const firstUnseen = recentNotifications.find(n => !sessionSeen.includes(n.id));
        if (firstUnseen) {
          setActiveFloatingNotif(firstUnseen);
          sessionStorage.setItem('godshop_session_seen_alerts', JSON.stringify([...sessionSeen, firstUnseen.id]));
          const timer = setTimeout(() => {
            setActiveFloatingNotif(null);
          }, 12000);
          return () => clearTimeout(timer);
        }
      }
    }
  }, [isAuthenticated, recentNotifications.length, allNotifications.length, notifPermission, notifConfig.floatingPopupEnabled, notifConfig.enabled]);

  // Global listener for in-app phone-screen banners & realtime remote client registrations (APK/EXE/Web)
  useEffect(() => {
    if (!isAuthenticated) return;

    let bannerTimer: any = null;

    const handleInAppNotif = (e: any) => {
      const record: InAppNotificationRecord | undefined = e?.detail;
      if (!record) return;
      const cfg = getNotificationConfig();
      if (!cfg.floatingPopupEnabled) return;
      setActiveScreenBanner(record);
      if (bannerTimer) clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => {
        setActiveScreenBanner(null);
      }, 9000);
    };

    const handleRealtimeChange = (e: any) => {
      const detail = e?.detail;
      if (!detail) return;
      const { table, eventType, newRecord } = detail;

      if (table === 'public_clients' && eventType === 'INSERT' && newRecord?.id) {
        queryClient.invalidateQueries({ queryKey: ['pendingRemote'] });
        try {
          const seenRemote: string[] = JSON.parse(localStorage.getItem('godshop_notified_remote_ids') || '[]');
          if (!seenRemote.includes(newRecord.id)) {
            seenRemote.push(newRecord.id);
            localStorage.setItem('godshop_notified_remote_ids', JSON.stringify(seenRemote.slice(-100)));
            notificationService.scheduleLocalNotification(
              'Novo Cadastro Remoto Recebido!',
              `${newRecord.name || 'Cliente'} enviou a ficha cadastral para confirmação.`,
              {
                category: 'remote_client',
                route: '/clients',
                clientName: newRecord.name,
                clientPhone: newRecord.phone,
              }
            );
          }
        } catch {}
      } else if (table === 'clients' && eventType === 'INSERT' && newRecord?.id) {
        queryClient.invalidateQueries({ queryKey: ['clients'] });
        try {
          const localCreated: string[] = JSON.parse(sessionStorage.getItem('godshop_local_created_client_ids') || '[]');
          const notifiedClients: string[] = JSON.parse(sessionStorage.getItem('godshop_notified_client_ids') || '[]');
          if (!localCreated.includes(newRecord.id) && !notifiedClients.includes(newRecord.id)) {
            notifiedClients.push(newRecord.id);
            sessionStorage.setItem('godshop_notified_client_ids', JSON.stringify(notifiedClients.slice(-100)));
            notificationService.scheduleLocalNotification(
              'Novo Cliente Cadastrado!',
              `${newRecord.name || 'Cliente'} foi cadastrado e sincronizado no GODSHOP.`,
              {
                category: 'client',
                route: '/clients',
                clientName: newRecord.name,
                clientPhone: newRecord.phone,
              }
            );
          }
        } catch {}
      } else if ((table === 'users' || table === 'public_users') && eventType === 'INSERT' && newRecord?.id) {
        queryClient.invalidateQueries({ queryKey: ['systemUsers'] });
        try {
          const notifiedUsers: string[] = JSON.parse(sessionStorage.getItem('godshop_notified_user_ids') || '[]');
          if (!notifiedUsers.includes(newRecord.id)) {
            notifiedUsers.push(newRecord.id);
            sessionStorage.setItem('godshop_notified_user_ids', JSON.stringify(notifiedUsers.slice(-100)));
            notificationService.scheduleLocalNotification(
              'Novo Usuário Cadastrado!',
              `${newRecord.name || 'Usuário'} foi adicionado à equipe do sistema.`,
              {
                category: 'client',
                route: '/users',
                clientName: newRecord.name,
                clientPhone: newRecord.phone,
              }
            );
          }
        } catch {}
      } else if ((table === 'sales' || table === 'public_sales') && (eventType === 'UPDATE' || eventType === 'INSERT') && newRecord?.id) {
        const hasSig = Boolean(
          newRecord.signature_data ||
          newRecord.signed_at ||
          newRecord.sale_data?.signature_data ||
          newRecord.sale_data?.signatureInfo?.signature_data
        );
        const hadSigBefore = Boolean(detail.oldRecord?.signature_data || detail.oldRecord?.signed_at);
        if (hasSig && !hadSigBefore) {
          queryClient.invalidateQueries({ queryKey: ['sales'] });
          try {
            const notifiedSigs: string[] = JSON.parse(localStorage.getItem('godshop_notified_signature_ids') || '[]');
            if (!notifiedSigs.includes(newRecord.id)) {
              notifiedSigs.push(newRecord.id);
              localStorage.setItem('godshop_notified_signature_ids', JSON.stringify(notifiedSigs.slice(-200)));
              const saleObj = newRecord.sale_data?.sale || newRecord;
              const matchedSale = salesById.get(newRecord.id) || saleObj;
              const matchedClient = matchedSale?.client_id ? clientsById.get(matchedSale.client_id) : undefined;
              const signerName =
                newRecord.client_name ||
                newRecord.sale_data?.client?.name ||
                matchedClient?.name ||
                matchedSale?.client_name ||
                'Cliente';
              const signerPhone =
                newRecord.sale_data?.client?.phone ||
                matchedClient?.phone ||
                undefined;
              const itemDesc =
                matchedSale?.item_name ||
                newRecord.sale_data?.product?.model ||
                newRecord.sale_data?.product?.name ||
                '';

              notificationService.scheduleLocalNotification(
                'Assinatura Concluída!',
                `${signerName} acabou de assinar o termo${itemDesc ? ` (${itemDesc})` : ''} com sucesso.`,
                {
                  category: 'signature',
                  route: '/sales',
                  clientName: signerName,
                  clientPhone: signerPhone,
                  amount: Number(matchedSale?.sell_price || 0) || undefined,
                }
              );
            }
          } catch {}
        }
      }
    };

    window.addEventListener('godshop_inapp_notification', handleInAppNotif);
    window.addEventListener('supabase_realtime_change', handleRealtimeChange);
    return () => {
      if (bannerTimer) clearTimeout(bannerTimer);
      window.removeEventListener('godshop_inapp_notification', handleInAppNotif);
      window.removeEventListener('supabase_realtime_change', handleRealtimeChange);
    };
  }, [isAuthenticated, queryClient, salesList, clientsList]);

  // Detect completed signatures across cloud polling / offline sync (when client signs via /#/assinar/:id)
  useEffect(() => {
    if (!isAuthenticated || !Array.isArray(salesList) || salesList.length === 0) return;
    try {
      const pendingSet = new Set<string>(JSON.parse(localStorage.getItem('godshop_pending_signature_ids') || '[]'));
      const notifiedSet = new Set<string>(JSON.parse(localStorage.getItem('godshop_notified_signature_ids') || '[]'));
      const baselineInitialized = localStorage.getItem('godshop_sig_baseline_done') === '1';

      if (!baselineInitialized) {
        for (const s of salesList) {
          if (!s?.id) continue;
          if (s.signature_data || s.signed_at) {
            notifiedSet.add(s.id);
          } else {
            pendingSet.add(s.id);
          }
        }
        localStorage.setItem('godshop_sig_baseline_done', '1');
        localStorage.setItem('godshop_pending_signature_ids', JSON.stringify(Array.from(pendingSet).slice(-300)));
        localStorage.setItem('godshop_notified_signature_ids', JSON.stringify(Array.from(notifiedSet).slice(-300)));
        return;
      }

      let pendingChanged = false;
      let notifiedChanged = false;

      for (const s of salesList) {
        if (!s?.id) continue;
        const isSigned = Boolean(s.signature_data || s.signed_at);
        if (!isSigned) {
          if (!pendingSet.has(s.id)) {
            pendingSet.add(s.id);
            pendingChanged = true;
          }
        } else {
          if (pendingSet.has(s.id) && !notifiedSet.has(s.id)) {
            pendingSet.delete(s.id);
            notifiedSet.add(s.id);
            pendingChanged = true;
            notifiedChanged = true;

            const client = s.client_id ? clientsById.get(s.client_id) : undefined;
            const signerName = client?.name || s.client_name || 'Cliente';
            const itemDesc = s.item_name || (Array.isArray(s.items) && s.items[0]?.name) || '';

            notificationService.scheduleLocalNotification(
              'Assinatura Concluída!',
              `${signerName} concluiu a assinatura do termo${itemDesc ? ` (${itemDesc})` : ''}.`,
              {
                category: 'signature',
                route: '/sales',
                clientName: signerName,
                clientPhone: client?.phone,
                amount: Number(s.sell_price || 0) || undefined,
              }
            );
          } else if (pendingSet.has(s.id)) {
            pendingSet.delete(s.id);
            pendingChanged = true;
          }
        }
      }

      if (pendingChanged) {
        localStorage.setItem('godshop_pending_signature_ids', JSON.stringify(Array.from(pendingSet).slice(-300)));
      }
      if (notifiedChanged) {
        localStorage.setItem('godshop_notified_signature_ids', JSON.stringify(Array.from(notifiedSet).slice(-300)));
      }
    } catch {}
  }, [isAuthenticated, salesList, clientsById]);

  // Also ensure polled remote registrations trigger notifications if they arrived while offline/closed
  useEffect(() => {
    if (!isAuthenticated || !Array.isArray(pendingRemoteList) || pendingRemoteList.length === 0) return;
    try {
      const seenRemote: string[] = JSON.parse(localStorage.getItem('godshop_notified_remote_ids') || '[]');
      const unseen = pendingRemoteList.filter((item: any) => item?.id && !seenRemote.includes(item.id));
      if (unseen.length === 0) return;

      const updatedSeen = [...seenRemote, ...unseen.map((u: any) => u.id)].slice(-100);
      localStorage.setItem('godshop_notified_remote_ids', JSON.stringify(updatedSeen));

      unseen.slice(0, 3).forEach((item: any) => {
        notificationService.scheduleLocalNotification(
          'Cadastro Remoto Aguardando Confirmação!',
          `${item.name || 'Cliente'} enviou uma ficha cadastral pelo link externo.`,
          {
            category: 'remote_client',
            route: '/clients',
            clientName: item.name,
            clientPhone: item.phone,
          }
        );
      });
    } catch {}
  }, [isAuthenticated, pendingRemoteList]);
  
  const [bgImage, setBgImage] = useState<string>('/background.jpg');
  const [logoImage, setLogoImage] = useState<string | null>(null);
  const [isRealtimeConnected, setIsRealtimeConnected] = useState<boolean>(true);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isAppInstalled, setIsAppInstalled] = useState<boolean>(false);

  useEffect(() => {
    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    const handleAppInstalled = () => {
      setIsAppInstalled(true);
      setDeferredPrompt(null);
      toast.success('GODSHOP instalado com sucesso no seu celular!');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);

    if (typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches) {
      setIsAppInstalled(true);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleInstallApp = async () => {
    triggerHaptic('heavy');
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        toast.success('Instalando o aplicativo no seu dispositivo...');
      }
      setDeferredPrompt(null);
    } else {
      setIsNotifGuideOpen(true);
    }
  };

  useEffect(() => {
    const handleStatus = (e: any) => {
      if (e.detail && typeof e.detail.connected === 'boolean') {
        setIsRealtimeConnected(e.detail.connected);
      }
    };
    const handleCustomInstall = () => {
      handleInstallApp();
    };
    window.addEventListener('supabase_realtime_status', handleStatus);
    window.addEventListener('godshop_trigger_app_install', handleCustomInstall);
    return () => {
      window.removeEventListener('supabase_realtime_status', handleStatus);
      window.removeEventListener('godshop_trigger_app_install', handleCustomInstall);
    };
  }, [deferredPrompt]);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('app_theme');
    return (saved as 'light' | 'dark') || 'dark';
  });

  const [isNavBarVisible, setIsNavBarVisible] = useState<boolean>(() => {
    const saved = localStorage.getItem('app_nav_bar_visible');
    return saved !== 'false';
  });

  const toggleNavBar = () => {
    setIsNavBarVisible(prev => {
      const next = !prev;
      localStorage.setItem('app_nav_bar_visible', String(next));
      return next;
    });
  };

  useEffect(() => {
    const loadSettings = async () => {
      // Set local first as immediate state
      setBgImage(localStorage.getItem('app_background') || '/background.jpg');
      setLogoImage(localStorage.getItem('app_logo') || '/logo.png');

      try {
        const queryParams = user?.id ? `?userId=${user.id}` : '';
        const res = await fetch(`/api/settings${queryParams}`);
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const serverSettings = await res.json();
          if (serverSettings && typeof serverSettings === 'object') {
            if (serverSettings.app_background) {
              await safeSaveStoreSetting('app_background', serverSettings.app_background);
              setBgImage(serverSettings.app_background);
            }
            if (serverSettings.app_logo !== undefined) {
              if (serverSettings.app_logo) {
                await safeSaveStoreSetting('app_logo', serverSettings.app_logo);
                setLogoImage(serverSettings.app_logo);
              } else {
                localStorage.removeItem('app_logo');
                setLogoImage('/logo.png');
              }
            }
          }
        }
      } catch (err) {
        // Gracefully fallback to localStorage when server is unreachable or offline
        console.warn("Using local settings (offline/server unreachable):", err);
      }
    };

    loadSettings();
    window.addEventListener('settings_updated', loadSettings);
    return () => window.removeEventListener('settings_updated', loadSettings);
  }, [user?.id]);

  useEffect(() => {
    localStorage.setItem('app_theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  useEffect(() => {
    const handleScroll = () => {
      if (mainRef.current) {
        setShowScrollTop(mainRef.current.scrollTop > 300);
      }
    };

    const mainElement = mainRef.current;
    if (mainElement) {
      mainElement.addEventListener('scroll', handleScroll);
    }
    return () => {
      if (mainElement) {
        mainElement.removeEventListener('scroll', handleScroll);
      }
    };
  }, []);

  // Bi-directional horizontal wheel scroll support for tables and tabs
  useEffect(() => {
    const handleHorizontalWheel = (e: WheelEvent) => {
      // If user is already scrolling with horizontal tilt/touchpad (deltaX) or holding Shift, native handler does it
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) return;

      const target = e.target as HTMLElement | null;
      if (!target) return;

      let current: HTMLElement | null = target;
      while (current && current !== document.body && current !== document.documentElement) {
        const style = window.getComputedStyle(current);
        const overflowX = style.overflowX;
        const isHorizontalScrollable = (overflowX === 'auto' || overflowX === 'scroll') && current.scrollWidth > current.clientWidth + 2;
        const isVerticalScrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && current.scrollHeight > current.clientHeight + 2;

        if (isHorizontalScrollable && !isVerticalScrollable) {
          const delta = e.deltaY || e.deltaX;
          const canScrollLeft = current.scrollLeft > 0 && delta < 0;
          const canScrollRight = current.scrollLeft < (current.scrollWidth - current.clientWidth - 1) && delta > 0;

          if (canScrollLeft || canScrollRight) {
            current.scrollLeft += delta;
            e.preventDefault();
            return;
          }
        }
        current = current.parentElement;
      }
    };

    window.addEventListener('wheel', handleHorizontalWheel, { passive: false });
    return () => window.removeEventListener('wheel', handleHorizontalWheel);
  }, []);

  const scrollToTop = () => {
    if (mainRef.current) {
      mainRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const toggleTheme = () => {
    setTheme(prev => {
      const next = prev === 'light' ? 'dark' : 'light';
      localStorage.setItem('app_theme', next);
      window.dispatchEvent(new Event('theme_changed'));
      return next;
    });
  };

  useEffect(() => {
    const handleOpenAuth = () => setIsAuthModalOpen(true);
    const handleThemeChange = () => {
      const saved = localStorage.getItem('app_theme') as 'light' | 'dark';
      if (saved) {
        setTheme(saved);
      }
    };
    window.addEventListener('open_auth_modal', handleOpenAuth);
    window.addEventListener('theme_changed', handleThemeChange);
    return () => {
      window.removeEventListener('open_auth_modal', handleOpenAuth);
      window.removeEventListener('theme_changed', handleThemeChange);
    };
  }, []);

  const [isNavOverflowing, setIsNavOverflowing] = useState(false);
  const [navCanScrollLeft, setNavCanScrollLeft] = useState(false);
  const [navCanScrollRight, setNavCanScrollRight] = useState(false);
  const navScrollRef = useRef<HTMLDivElement>(null);
  const isDraggingNav = useRef(false);
  const startXNav = useRef(0);
  const scrollLeftNav = useRef(0);
  const hasDraggedNav = useRef(false);

  const checkNavScroll = useCallback(() => {
    if (navScrollRef.current) {
      const { scrollLeft, scrollWidth, clientWidth } = navScrollRef.current;
      const overflowing = scrollWidth > clientWidth + 4;
      setIsNavOverflowing(overflowing);
      setNavCanScrollLeft(overflowing && scrollLeft > 6);
      setNavCanScrollRight(overflowing && scrollLeft < scrollWidth - clientWidth - 6);
    }
  }, []);

  const scrollNav = (direction: 'left' | 'right') => {
    if (navScrollRef.current) {
      const scrollAmount = 280;
      navScrollRef.current.scrollBy({
        left: direction === 'left' ? -scrollAmount : scrollAmount,
        behavior: 'smooth'
      });
      setTimeout(checkNavScroll, 350);
    }
  };

  const handleNavMouseDown = (e: React.MouseEvent) => {
    if (!navScrollRef.current) return;
    isDraggingNav.current = true;
    hasDraggedNav.current = false;
    startXNav.current = e.pageX - navScrollRef.current.offsetLeft;
    scrollLeftNav.current = navScrollRef.current.scrollLeft;
  };

  const handleNavMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingNav.current || !navScrollRef.current) return;
    const x = e.pageX - navScrollRef.current.offsetLeft;
    const walk = (x - startXNav.current) * 1.4;
    if (Math.abs(walk) > 4) {
      hasDraggedNav.current = true;
    }
    navScrollRef.current.scrollLeft = scrollLeftNav.current - walk;
    checkNavScroll();
  };

  const handleNavMouseUpOrLeave = () => {
    isDraggingNav.current = false;
    setTimeout(() => {
      hasDraggedNav.current = false;
    }, 60);
  };

  useEffect(() => {
    const el = navScrollRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY !== 0 && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
        checkNavScroll();
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [isNavBarVisible, checkNavScroll]);

  useEffect(() => {
    checkNavScroll();
    window.addEventListener('resize', checkNavScroll);
    return () => window.removeEventListener('resize', checkNavScroll);
  }, [isNavBarVisible, checkNavScroll]);

  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
    setActiveSubMenu(null);
    checkNavScroll();
    const timer = setTimeout(() => {
      if (navScrollRef.current) {
        const activeEl = navScrollRef.current.querySelector<HTMLElement>('[data-active="true"]');
        if (activeEl) {
          activeEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
        checkNavScroll();
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [location.pathname, checkNavScroll]);

  const navigation: Array<{
    name: string;
    href: string;
    icon: any;
    subItems?: Array<{ name: string; href: string; icon: any }>;
  }> = [
    { name: 'Dashboard', href: '/', icon: LayoutDashboard },
    { name: 'Produtos', href: '/products', icon: Package },
    { name: 'Mimos', href: '/gifts', icon: Gift },
    { name: 'Vendas', href: '/sales', icon: ShoppingCart },
    { name: 'Gestão de Lucros', href: '/profits', icon: TrendingUp },
    { name: 'Cobranças', href: '/collections', icon: DollarSign },
    { name: 'Clientes', href: '/clients', icon: Users },
    { name: 'Fornecedores', href: '/suppliers', icon: Truck },
    { name: 'Nota NF', href: '/fiscal', icon: Receipt },
    { name: 'Tabela de Preços', href: '/prices', icon: FileText },
    { name: 'Anotações', href: '/notes', icon: ClipboardList },
    { name: 'Usuários', href: '/users', icon: User },
  ];

  return (
    <div 
      className={cn(
        "flex flex-col h-[100dvh] overflow-hidden text-foreground font-sans transition-colors duration-500 relative",
        theme === 'dark' ? 'dark' : ''
      )}
    >
      {/* Real Smartphone-Style Floating Notification Banner (Client / System Events) */}
      {activeScreenBanner && !activeFloatingNotif && (
        <div className="fixed top-4 left-4 right-4 sm:left-auto sm:right-4 sm:w-96 z-[9999] animate-in slide-in-from-top-12 duration-300">
          <div className={cn(
            "p-4 rounded-2xl border shadow-[0_25px_50px_-12px_rgba(0,0,0,0.45)] backdrop-blur-md transition-all relative flex flex-col gap-3",
            theme === 'dark'
              ? "bg-zinc-950/95 border-emerald-500/25 text-white"
              : "bg-white/95 border-emerald-500/25 text-zinc-900 shadow-xl"
          )}>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className={cn(
                  "p-2 rounded-xl border shrink-0",
                  activeScreenBanner.category === 'signature'
                    ? "bg-amber-500/15 text-amber-400 border-amber-500/30"
                    : "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                )}>
                  {activeScreenBanner.category === 'signature' ? (
                    <FileCheck className="h-5 w-5" />
                  ) : activeScreenBanner.category === 'client' || activeScreenBanner.category === 'remote_client' ? (
                    <UserCheck className="h-5 w-5" />
                  ) : (
                    <Bell className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className={cn(
                      "font-extrabold text-[10px] tracking-widest uppercase",
                      activeScreenBanner.category === 'signature' ? "text-amber-400" : "text-emerald-500"
                    )}>
                      {activeScreenBanner.category === 'signature' ? 'ASSINATURA CONCLUÍDA' : 'GODSHOP ALERTA'}
                    </span>
                    <span className="text-[10px] text-muted-foreground font-medium">Agora</span>
                  </div>
                  <h5 className="font-bold text-sm truncate">{activeScreenBanner.title}</h5>
                </div>
              </div>
              <button
                onClick={() => setActiveScreenBanner(null)}
                className="p-1.5 rounded-lg hover:bg-muted/20 transition-colors cursor-pointer shrink-0"
                aria-label="Fechar alerta"
              >
                <X className="h-4 w-4 opacity-70 hover:opacity-100" />
              </button>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              {activeScreenBanner.body}
            </p>

            <div className="flex gap-2">
              <button
                onClick={() => setActiveScreenBanner(null)}
                className="flex-1 py-2 text-xs font-semibold bg-muted/40 hover:bg-muted/60 rounded-xl border border-border transition cursor-pointer text-center"
              >
                Fechar
              </button>
              <Link
                to={activeScreenBanner.route || '/clients'}
                onClick={() => setActiveScreenBanner(null)}
                className="flex-1 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer text-center"
              >
                Abrir Aba
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Real Smartphone-Style Floating Notification Banner */}
      {activeFloatingNotif && (
        <div className="fixed top-4 left-4 right-4 sm:left-auto sm:right-4 sm:w-96 z-[9999] animate-in slide-in-from-top-12 duration-500">
          <div className={cn(
            "p-4 rounded-2xl border shadow-[0_25px_50px_-12px_rgba(0,0,0,0.5)] backdrop-blur-md transition-all relative flex flex-col gap-3",
            theme === 'dark' 
              ? "bg-zinc-950/95 border-white/10 text-white" 
              : "bg-white/95 border-black/10 text-zinc-900 shadow-xl"
          )}>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-emerald-500/10 text-emerald-500 rounded-xl border border-emerald-500/20">
                  <Bell className="h-5 w-5 animate-bounce" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-extrabold text-[10px] tracking-widest uppercase text-emerald-500">GODSHOP NOTIFICAÇÃO</span>
                    <span className="h-1 w-1 rounded-full bg-zinc-500"></span>
                    <span className="text-[10px] text-muted-foreground font-medium">Agora mesmo</span>
                  </div>
                  <h5 className="font-bold text-sm">Lembrete de Vencimento!</h5>
                </div>
              </div>
              <button 
                onClick={() => setActiveFloatingNotif(null)}
                className="p-1 rounded-lg hover:bg-muted/15 transition-colors cursor-pointer"
              >
                <X className="h-4 w-4 opacity-60 hover:opacity-100" />
              </button>
            </div>

            <div className="space-y-1 pl-1">
              <p className="text-xs font-semibold">
                A <span className="text-emerald-500 font-bold">{activeFloatingNotif.installmentIndex}ª parcela</span> de <span className="font-bold underline decoration-emerald-500">{activeFloatingNotif.clientName}</span> está pendente!
              </p>
              <p className="text-[11px] text-muted-foreground">
                Item: {activeFloatingNotif.itemName} • Vence: <span className="font-bold text-amber-500">{
                  activeFloatingNotif.daysDiff === 0 ? "HOJE" : 
                  activeFloatingNotif.daysDiff === 1 ? "AMANHÃ" : 
                  activeFloatingNotif.daysDiff === 2 ? "EM 2 DIAS" : 
                  activeFloatingNotif.daysDiff === 3 ? "EM 3 DIAS" : 
                  activeFloatingNotif.daysDiff === -1 ? "ONTEM" : 
                  activeFloatingNotif.daysDiff === -2 ? "HÁ 2 DIAS" : 
                  activeFloatingNotif.daysDiff === -3 ? "HÁ 3 DIAS" : 
                  `há ${Math.abs(activeFloatingNotif.daysDiff)} dias`
                }</span>
              </p>
            </div>

            <div className="flex items-center justify-between bg-muted/30 px-3 py-2.5 rounded-xl border border-muted/20">
              <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">Valor Cobrado</span>
              <span className="font-black text-emerald-500 text-lg">{formatBRL(activeFloatingNotif.expectedAmount)}</span>
            </div>

            <div className="flex gap-2">
              <button
                onClick={() => setActiveFloatingNotif(null)}
                className="flex-1 py-2 text-xs font-semibold bg-muted/40 hover:bg-muted/60 rounded-xl border border-muted/20 transition cursor-pointer text-center"
              >
                Lembrar Depois
              </button>
              
              {activeFloatingNotif.clientPhone ? (
                <a
                  href={`https://api.whatsapp.com/send?phone=${activeFloatingNotif.clientPhone}&text=${encodeURIComponent(
                    `Olá, *${activeFloatingNotif.clientName}*! 😊 Aqui é a *${layoutAttendantName}*, assistente virtual da *GODSHOP*. (Esta é uma mensagem automática)\n\nPassando para lembrar que a *${activeFloatingNotif.installmentIndex}ª Parcela* de *${formatBRL(activeFloatingNotif.expectedAmount)}* referente à compra do *${activeFloatingNotif.itemName}* ` +
                    (activeFloatingNotif.daysDiff === 0 ? "vence *HOJE*!" : activeFloatingNotif.daysDiff === 1 ? "vence *AMANHÃ*!" : activeFloatingNotif.daysDiff === 2 ? "vence em *2 DIAS*!" : activeFloatingNotif.daysDiff === 3 ? "vence em *3 DIAS*!" : activeFloatingNotif.daysDiff === -1 ? "venceu *ONTEM*. Caso já tenha pago, favor desconsiderar." : activeFloatingNotif.daysDiff === -2 ? "venceu há *2 DIAS*. Caso já tenha pago, favor desconsiderar." : activeFloatingNotif.daysDiff === -3 ? "venceu há *3 DIAS*. Caso já tenha pago, favor desconsiderar." : `venceu em ${format(typeof activeFloatingNotif.dueDate === 'string' ? parseLocalDate(activeFloatingNotif.dueDate) : activeFloatingNotif.dueDate, 'dd/MM/yyyy')}. Caso já tenha pago, favor desconsiderar.`) +
                    `\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n*${layoutPixInfo}*\n\nCaso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos à disposição! 🤍`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setActiveFloatingNotif(null)}
                  className="flex-1 py-2 text-xs font-black bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-500/10 transition cursor-pointer text-center"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Cobrar WhatsApp
                </a>
              ) : (
                <span className="flex-1 py-2 text-xs font-bold bg-muted text-muted-foreground rounded-xl flex items-center justify-center gap-1 text-[10px] select-none">
                  Sem Telefone
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fixed Background Layer with vibrant, luminous contrast */}
      <div 
        className={cn(
          "fixed inset-0 z-0 bg-cover bg-center bg-no-repeat transition-all duration-700",
          theme === 'dark' ? "bg-gradient-to-br from-slate-900 via-slate-950 to-emerald-950/40" : "bg-gradient-to-br from-slate-50 via-slate-100 to-emerald-50/30"
        )}
        style={{ 
          backgroundImage: bgImage ? `linear-gradient(to bottom, ${theme === 'dark' ? 'rgba(15,23,42,0.35)' : 'rgba(255,255,255,0.85)'}, ${theme === 'dark' ? 'rgba(15,23,42,0.55)' : 'rgba(241,245,249,0.92)'}), url(${bgImage})` : undefined,
        }}
      />

      {/* Luminous Ambient Glow Overlay */}
      <div className="fixed inset-0 pointer-events-none opacity-50 dark:opacity-40 mix-blend-screen z-0">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[80%] h-[80%] rounded-full bg-emerald-500/10 blur-[150px]"></div>
      </div>

      {/* Header */}
      <header className={cn(
        "backdrop-blur-md border-b flex items-center px-4 sm:px-6 py-3 shrink-0 z-50 shadow-2xl transition-colors duration-500",
        theme === 'dark' ? "bg-background/20 border-white/5" : "bg-white/40 border-black/5"
      )}>
        <div className="flex-1 flex items-center gap-2">
          {/* Left side spacer */}
        </div>
        
        <div className="flex-none flex items-center justify-center py-1.5 gap-2 sm:gap-3 max-w-[70%] sm:max-w-none">
          <Link 
            to="/"
            className="flex items-center gap-2 sm:gap-3 group cursor-pointer"
          >
            {logoImage ? (
              <div className="relative shrink-0">
                <div className={cn(
                  "absolute -inset-1 rounded-lg sm:rounded-xl blur-[2px] opacity-60",
                  theme === 'dark' ? "bg-gradient-to-b from-white/40 to-transparent" : "bg-gradient-to-b from-black/20 to-transparent"
                )}></div>
                <img 
                  src={logoImage} 
                  alt="Logo" 
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (!img.src.includes('logo.png')) {
                      img.src = '/logo.png';
                    } else if (!img.src.includes('apple-touch-icon.png')) {
                      img.src = '/apple-touch-icon.png';
                    }
                  }}
                  className={cn(
                    "relative h-9 w-9 sm:h-11 sm:w-11 object-cover rounded-lg sm:rounded-xl shadow-lg border transition-all duration-300 group-hover:scale-105 group-hover:rotate-3",
                    theme === 'dark' ? "border-white/30" : "border-black/15"
                  )} 
                />
              </div>
            ) : (
              <div className={cn(
                "p-2 sm:p-2.5 rounded-lg sm:rounded-xl border shadow-inner shrink-0 transition-all duration-300 group-hover:scale-105",
                theme === 'dark' ? "bg-white/5 border-white/20" : "bg-black/5 border-black/15"
              )}>
                <Smartphone className={cn("h-5 w-5 sm:h-6 sm:w-6", theme === 'dark' ? "text-white/90" : "text-black/90")} />
              </div>
            )}
            <div className="flex flex-col items-center min-w-0">
              <h1 className="text-xl sm:text-2xl tracking-[0.15em] sm:tracking-[0.2em] leading-none flex items-baseline truncate">
                <span className={cn(
                  "font-black transition-all duration-300 group-hover:tracking-[0.22em] group-hover:text-emerald-400",
                  theme === 'dark' ? "text-white drop-shadow-[0_0_15px_rgba(255,255,255,0.4)]" : "text-black drop-shadow-[0_0_15px_rgba(0,0,0,0.15)]"
                )}>
                  GOD
                </span>
                <span className={cn("font-thin ml-1 transition-colors", theme === 'dark' ? "text-white/80" : "text-black/70")}>
                  SHOP
                </span>
              </h1>
              <div className={cn(
                "h-[2px] w-full mt-1 transition-all duration-500 group-hover:w-[120%]",
                theme === 'dark' ? "bg-gradient-to-r from-transparent via-emerald-400 to-transparent" : "bg-gradient-to-r from-transparent via-emerald-600 to-transparent"
              )}></div>
            </div>
          </Link>
        </div>

        <div className="flex-1 flex justify-end items-center gap-1.5 sm:gap-2">

          {/* Notifications Bell & Dropdown */}
          {isAuthenticated && (
            <div className="relative">
              <button
                onClick={() => setIsNotifOpen(!isNotifOpen)}
                className={cn(
                  "p-1.5 sm:p-2 rounded-lg border transition-all shadow-xl group relative flex items-center justify-center cursor-pointer",
                  theme === 'dark' ? "bg-white/5 hover:bg-white/10 border-white/10" : "bg-black/5 hover:bg-black/10 border-black/10",
                  isNotifOpen ? "ring-2 ring-emerald-500/50" : ""
                )}
                title="Notificações de Parcelas"
              >
                <Bell className={cn(
                  "h-4 w-4 sm:h-5 sm:w-5 transition-transform", 
                  theme === 'dark' ? "text-white/80" : "text-black/80",
                  badgeCount > 0 ? "animate-wiggle" : ""
                )} />
                
                {/* Badge for active notifications */}
                {badgeCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 w-4">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-4 w-4 bg-red-500 text-[10px] font-bold text-white items-center justify-center">
                      {badgeCount}
                    </span>
                  </span>
                )}
              </button>

              {/* Notification Dropdown Panel */}
              {isNotifOpen && (
                <>
                  <div 
                    className="fixed inset-0 z-40" 
                    onClick={() => setIsNotifOpen(false)} 
                  />
                  <div className={cn(
                    "fixed left-4 right-4 top-[68px] sm:absolute sm:left-auto sm:right-0 sm:top-auto sm:w-96 sm:mt-2 rounded-2xl border shadow-2xl overflow-hidden z-50 animate-in fade-in slide-in-from-top-2 duration-200",
                    theme === 'dark' 
                      ? "bg-zinc-950/95 border-white/10 text-white backdrop-blur-xl" 
                      : "bg-white/95 border-black/10 text-zinc-900 backdrop-blur-xl"
                  )}>
                    <div className="p-3 border-b border-muted/30 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Sparkles className="h-4 w-4 text-amber-500 shrink-0" />
                        <h4 className="font-bold text-sm truncate">Controle de Parcelas</h4>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={handleTriggerAllAutomations}
                          disabled={isSendingAllNotif}
                          className="p-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-full transition-all flex items-center justify-center shadow-sm cursor-pointer disabled:opacity-50 border border-emerald-400/20 active:scale-90"
                          title="Disparar Automação de Cobrança (WhatsApp / Webhook)"
                        >
                          <Zap className="h-3.5 w-3.5 text-amber-300 animate-pulse" />
                        </button>
                        <span className={cn(
                          "text-[10px] font-bold px-2 py-0.5 rounded-full",
                          badgeCount > 0 ? "bg-red-500/10 text-red-500" : "bg-emerald-500/10 text-emerald-500"
                         )}>
                          {badgeCount} Alertas
                        </span>
                      </div>
                    </div>

                    {/* Tabs */}
                    <div className="flex border-b border-muted/30 text-xs">
                      <button
                        onClick={() => setNotifTab('recent')}
                        className={cn(
                          "flex-1 py-2 text-center font-semibold border-b-2 transition-colors cursor-pointer",
                          notifTab === 'recent'
                            ? "border-emerald-500 text-emerald-500"
                            : "border-transparent text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Atrasadas / Recentes
                      </button>
                      <button
                        onClick={() => setNotifTab('all')}
                        className={cn(
                          "flex-1 py-2 text-center font-semibold border-b-2 transition-colors cursor-pointer",
                          notifTab === 'all'
                            ? "border-emerald-500 text-emerald-500"
                            : "border-transparent text-muted-foreground hover:text-foreground"
                        )}
                      >
                        Pendentes ({allNotifications.length})
                      </button>
                    </div>

                    {/* Pending Remote Client Registrations Strip */}
                    {pendingRemoteList.length > 0 && (
                      <div className="p-3 bg-sky-500/10 border-b border-sky-500/20 flex items-center justify-between gap-2 text-left">
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold text-sky-400 flex items-center gap-1.5">
                            <UserCheck className="h-3.5 w-3.5 shrink-0" />
                            {pendingRemoteList.length} Cadastro(s) Aguardando Confirmação
                          </p>
                          <p className="text-[10px] text-muted-foreground truncate">
                            {pendingRemoteList.map((c: any) => c.name).slice(0, 2).join(', ')}
                          </p>
                        </div>
                        <Link
                          to="/clients"
                          onClick={() => setIsNotifOpen(false)}
                          className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-bold shrink-0 transition"
                        >
                          Confirmar
                        </Link>
                      </div>
                    )}

                    {/* Unread Confirmed Client / User / Signature Notifications */}
                    {unreadRegistrationFeed.length > 0 && (
                      <div className="p-3 bg-emerald-500/10 border-b border-emerald-500/20 space-y-2 text-left">
                        <p className="text-[11px] font-bold text-emerald-400 flex items-center gap-1.5">
                          <FileCheck className="h-3.5 w-3.5 shrink-0" />
                          Cadastros e Assinaturas ({unreadRegistrationFeed.length})
                        </p>
                        <div className="space-y-1.5 max-h-32 overflow-y-auto custom-scrollbar">
                          {unreadRegistrationFeed.slice(0, 4).map((reg) => (
                            <div key={reg.id} className="flex items-center justify-between gap-2 text-[11px] bg-background/40 px-2.5 py-1.5 rounded-lg border border-emerald-500/15">
                              <div className="min-w-0">
                                <p className="font-semibold text-foreground truncate">{reg.title}</p>
                                <p className="text-[10px] text-muted-foreground truncate">{reg.body}</p>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <Link
                                  to={reg.route || '/clients'}
                                  onClick={() => {
                                    markInAppNotificationRead(reg.id);
                                    setIsNotifOpen(false);
                                  }}
                                  className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold transition"
                                >
                                  Ver
                                </Link>
                                <button
                                  type="button"
                                  onClick={() => markInAppNotificationRead(reg.id)}
                                  className="p-1 rounded hover:bg-muted text-emerald-400 cursor-pointer"
                                  title="Marcar como lida"
                                >
                                  <Check className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Native system notification prompt (Compact Horizontal Design) */}
                    {notifPermission !== 'granted' && (
                      <div className="p-3 bg-emerald-500/5 border-b border-emerald-500/15 flex items-center justify-between gap-3 text-left">
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-bold text-emerald-400 flex items-center gap-1">
                            <Bell className="h-3.5 w-3.5 shrink-0 animate-pulse" />
                            Avisos no Celular
                          </p>
                          <p className="text-[10px] text-muted-foreground leading-tight mt-0.5">
                            Receba alertas de vencimento e cadastros na barra do aparelho.
                          </p>
                        </div>
                        <div className="flex flex-col gap-1 shrink-0">
                          <button
                            onClick={requestPushPermission}
                            className="py-1 px-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-[9px] font-black rounded-lg transition cursor-pointer shadow-sm uppercase tracking-wider text-center"
                          >
                            Ativar
                          </button>
                          <button
                            onClick={() => setIsNotifGuideOpen(true)}
                            className="text-[9px] text-emerald-500 hover:underline text-center cursor-pointer"
                          >
                            Ajuda?
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Scrollable List */}
                    <div className="max-h-[360px] overflow-y-auto divide-y divide-muted/15 custom-scrollbar">
                      {(notifTab === 'recent' ? recentNotifications : allNotifications).length === 0 ? (
                        <div className="p-8 text-center text-xs text-muted-foreground space-y-2">
                          <Check className="h-8 w-8 text-emerald-500 mx-auto" />
                          <p className="font-medium">Nenhuma parcela pendente nesta lista!</p>
                          <p className="text-[10px] opacity-70">Bom trabalho! Seus recebimentos estão em dia.</p>
                        </div>
                      ) : (
                        (notifTab === 'recent' ? recentNotifications : allNotifications).map((item) => {
                          // Define friendly diff text
                          let diffLabel = '';
                          let diffClass = '';
                          
                          if (item.daysDiff === 0) {
                            diffLabel = 'Vence Hoje';
                            diffClass = 'bg-amber-500/10 text-amber-500 font-bold border-amber-500/20';
                          } else if (item.daysDiff === 1) {
                            diffLabel = 'Vence Amanhã';
                            diffClass = 'bg-blue-500/10 text-blue-500 font-medium border-blue-500/20';
                          } else if (item.daysDiff === 2) {
                            diffLabel = 'Vence em 2 dias';
                            diffClass = 'bg-blue-500/5 text-blue-400 border-blue-500/10';
                          } else if (item.daysDiff === 3) {
                            diffLabel = 'Vence em 3 dias';
                            diffClass = 'bg-blue-500/5 text-blue-400 border-blue-500/10';
                          } else if (item.daysDiff === -1) {
                            diffLabel = 'Venceu Ontem';
                            diffClass = 'bg-red-500/10 text-red-500 font-bold border-red-500/20 animate-pulse';
                          } else if (item.daysDiff === -2) {
                            diffLabel = 'Venceu há 2 dias';
                            diffClass = 'bg-red-500/10 text-red-500 font-bold border-red-500/20';
                          } else if (item.daysDiff === -3) {
                            diffLabel = 'Venceu há 3 dias';
                            diffClass = 'bg-red-500/10 text-red-500 font-bold border-red-500/20';
                          } else if (item.daysDiff < -3) {
                            diffLabel = `Atrasada há ${Math.abs(item.daysDiff)} dias`;
                            diffClass = 'bg-rose-500/10 text-rose-500 font-bold border-rose-500/20';
                          } else {
                            diffLabel = `Vence em ${item.daysDiff} dias`;
                            diffClass = 'bg-neutral-500/10 text-neutral-400 border-neutral-500/15';
                          }

                          return (
                            <div key={item.id} className="p-3.5 hover:bg-muted/10 transition-colors space-y-2 text-xs">
                              <div className="flex items-start justify-between gap-2">
                                <div className="space-y-0.5 min-w-0 flex-1">
                                  <div className="font-bold flex items-center gap-1">
                                    <span className="truncate block">{item.clientName}</span>
                                  </div>
                                  <div className="text-[10px] text-muted-foreground flex items-center gap-1 truncate">
                                    <span className="truncate">{item.itemName}</span>
                                    <span>•</span>
                                    <span className="font-medium shrink-0">{item.installmentIndex}ª Parc.</span>
                                  </div>
                                </div>
                                <span className={cn("text-[9px] px-1.5 py-0.5 rounded border uppercase tracking-wider shrink-0", diffClass)}>
                                  {diffLabel}
                                </span>
                              </div>

                              <div className="flex items-center justify-between bg-muted/25 p-2 rounded-lg border border-muted/30">
                                <span className="text-muted-foreground text-[10px]">VALOR DA PARCELA</span>
                                <span className="font-black text-emerald-500 text-sm">{formatBRL(item.expectedAmount)}</span>
                              </div>

                              <div className="flex items-center gap-1.5 pt-1">
                                {item.clientPhone ? (
                                  <a
                                    href={`https://api.whatsapp.com/send?phone=${item.clientPhone}&text=${encodeURIComponent(
                                      `Olá, *${item.clientName}*! 😊 Aqui é a *${layoutAttendantName}*, assistente virtual da *GODSHOP*. (Esta é uma mensagem automática)\n\nPassando para lembrar que a *${item.installmentIndex}ª Parcela* de *${formatBRL(item.expectedAmount)}* referente à compra do *${item.itemName}* ` +
                                      (item.daysDiff === 0 ? "vence *HOJE*!" : item.daysDiff === 1 ? "vence *AMANHÃ*!" : item.daysDiff === 2 ? "vence em *2 DIAS*!" : item.daysDiff === 3 ? "vence em *3 DIAS*!" : item.daysDiff === -1 ? "venceu *ONTEM*. Caso já tenha pago, favor desconsiderar." : item.daysDiff === -2 ? "venceu há *2 DIAS*. Caso já tenha pago, favor desconsiderar." : item.daysDiff === -3 ? "venceu há *3 DIAS*. Caso já tenha pago, favor desconsiderar." : `venceu em ${format(typeof item.dueDate === 'string' ? parseLocalDate(item.dueDate) : item.dueDate, 'dd/MM/yyyy')}. Caso já tenha pago, favor desconsiderar.`) +
                                      `\n\nPor favor, realize o pagamento via Pix utilizando a chave abaixo:\n\n*${layoutPixInfo}*\n\nCaso já tenha realizado o pagamento, por favor desconsidere. Caso precise de ajuda, estamos à disposição! 🤍`
                                    )}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex-1 py-1.5 px-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg flex items-center justify-center gap-1 transition cursor-pointer"
                                  >
                                    <MessageSquare className="h-3 w-3" />
                                    Cobrar WhatsApp
                                  </a>
                                ) : (
                                  <span className="flex-1 py-1.5 px-2 bg-muted text-muted-foreground font-bold rounded-lg flex items-center justify-center gap-1 text-[10px] select-none">
                                    Sem Telefone
                                  </span>
                                )}
                                
                                <Link
                                  to="/sales"
                                  onClick={() => setIsNotifOpen(false)}
                                  className="py-1.5 px-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-semibold rounded-lg flex items-center justify-center gap-1 transition border border-zinc-700"
                                  title="Ver na página de Vendas"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </Link>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                    
                    <div className="p-3 bg-muted/20 border-t border-muted/50 flex items-center justify-between gap-2">
                      <Link
                        to="/settings?openNotif=1"
                        onClick={() => setIsNotifOpen(false)}
                        className="text-[10px] font-bold text-muted-foreground hover:text-foreground flex items-center gap-1"
                      >
                        <Settings2 className="h-3 w-3" />
                        Configurar Alertas
                      </Link>
                      <Link
                        to="/sales"
                        onClick={() => setIsNotifOpen(false)}
                        className="text-[10px] font-black text-emerald-500 hover:underline"
                      >
                        VENDAS & CARNÊS →
                      </Link>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Cloud Multi-Device Sync Button */}
          {isAuthenticated && (
            <button
              onClick={handleManualSync}
              disabled={isSyncingCloud}
              className={cn(
                "p-1.5 sm:px-2.5 sm:py-1.5 rounded-lg border transition-all shadow-xl group flex items-center gap-1.5 cursor-pointer disabled:opacity-50",
                theme === 'dark' ? "bg-white/5 hover:bg-white/10 border-white/10 text-white/80" : "bg-black/5 hover:bg-black/10 border-black/10 text-black/80"
              )}
              title="Sincronizar dados na nuvem entre PC, Notebook e Celular"
            >
              <Cloud className={cn("h-4 w-4 sm:h-4 sm:w-4 text-sky-400 shrink-0", isSyncingCloud && "animate-bounce")} />
              <span className="hidden lg:inline text-[11px] font-bold">
                {isSyncingCloud ? "Sincronizando..." : "Nuvem"}
              </span>
              {isSyncingCloud && (
                <RefreshCw className="h-3 w-3 animate-spin text-sky-300 hidden sm:inline" />
              )}
            </button>
          )}

          {/* Realtime Supabase Connection Badge & Diagnostic Button */}
          <button 
            onClick={() => setIsDiagnosticOpen(true)}
            className={cn(
              "hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-bold tracking-wider uppercase transition-all shadow-md cursor-pointer hover:scale-105",
              isRealtimeConnected 
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20"
                : "bg-amber-500/10 border-amber-500/30 text-amber-400 hover:bg-amber-500/20"
            )}
            title="Abrir Painel de Diagnóstico de Sincronização em Tempo Real (Web, APK & EXE)"
          >
            <span className={cn(
              "h-2 w-2 rounded-full shrink-0",
              isRealtimeConnected ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
            )} />
            <span>{isRealtimeConnected ? "Realtime ⚡" : "Reconectando"}</span>
          </button>



          <button
            onClick={toggleNavBar}
            className={cn(
              "p-1.5 sm:p-2 rounded-lg border transition-all shadow-xl group cursor-pointer",
              theme === 'dark' ? "bg-white/5 hover:bg-white/10 border-white/10" : "bg-black/5 hover:bg-black/10 border-black/10"
            )}
            title={isNavBarVisible ? 'Ocultar Barra de Funções' : 'Mostrar Barra de Funções'}
          >
            {isNavBarVisible ? (
              <EyeOff className={cn("h-4 w-4 sm:h-5 sm:w-5 transition-transform", theme === 'dark' ? "text-white/80" : "text-black/80")} />
            ) : (
              <Eye className={cn("h-4 w-4 sm:h-5 sm:w-5 transition-transform", theme === 'dark' ? "text-white/80" : "text-black/80")} />
            )}
          </button>

          <Link
            to="/settings"
            className={cn(
              "flex items-center gap-1.5 p-1.5 sm:px-3 sm:py-2 rounded-lg border text-xs sm:text-sm font-medium transition-all shadow-xl group cursor-pointer",
              theme === 'dark' ? "bg-white/5 hover:bg-white/10 border-white/10 text-white/80" : "bg-black/5 hover:bg-black/10 border-black/10 text-black/80"
            )}
            title="Configurações"
          >
            <SettingsIcon className="h-4 w-4 sm:h-4 sm:w-4 group-hover:rotate-90 transition-transform duration-500" />
            <span className="hidden sm:inline">Ajustes</span>
          </Link>
        </div>
      </header>

      {/* Main Content */}
      <main 
        ref={mainRef}
        className="flex-1 overflow-y-auto p-4 sm:p-8 relative z-10 custom-scrollbar overscroll-y-contain"
      >
        <div className={cn(
          "max-w-6xl mx-auto animate-fade-in sm:pb-6",
          isNavBarVisible ? "pb-24" : "pb-12"
        )}>
          <Suspense
            fallback={
              <div className="min-h-[50vh] flex flex-col items-center justify-center p-6 text-slate-200">
                <div className="w-6 h-6 rounded-full border-2 border-emerald-500/30 border-t-emerald-400 animate-spin mb-3" />
                <span className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-400">
                  Carregando módulo...
                </span>
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </div>
      </main>

      {/* Scroll to Top Button */}
      {showScrollTop && (
        <button
          onClick={scrollToTop}
          className={cn(
            "fixed right-6 z-[60] p-3 rounded-full shadow-2xl transition-all duration-300 animate-in fade-in slide-in-from-bottom-4",
            isNavBarVisible ? "bottom-24" : "bottom-6",
            theme === 'dark'
              ? "bg-white/20 text-white hover:bg-white/30 backdrop-blur-md border border-white/10"
              : "bg-black/10 text-slate-900 hover:bg-black/20 backdrop-blur-md border border-black/5"
          )}
          title="Voltar ao topo"
        >
          <ChevronUp className="h-6 w-6" />
        </button>
      )}

      {/* Bottom Navigation */}
      {isNavBarVisible ? (
        <nav className={cn(
          "backdrop-blur-3xl border-t shrink-0 z-50 shadow-[0_-10px_40px_rgba(0,0,0,0.1)] transition-all duration-500 relative",
          theme === 'dark' ? "bg-background/10 border-white/5 shadow-[0_-10px_40px_rgba(0,0,0,0.5)]" : "bg-white/60 border-black/5"
        )}>
          {/* Integrated Submenu Bar */}
          {activeSubMenu && navigation.find(n => n.name === activeSubMenu)?.subItems && (
            <div className={cn(
              "absolute bottom-[calc(100%+1px)] left-0 right-0 p-3 flex gap-2 overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none] border-b border-t shadow-2xl animate-in slide-in-from-bottom-4 duration-500",
              theme === 'dark' ? "bg-zinc-900/98 border-white/10" : "bg-white/98 border-black/10"
            )}>
              <div className="flex gap-2 mx-auto sm:mx-0 px-2 min-w-max">
                {navigation.find(n => n.name === activeSubMenu)?.subItems?.map((sub) => {
                  const isSubActive = location.pathname === sub.href;
                  return (
                    <Link
                      key={sub.name}
                      to={sub.href}
                      onClick={() => triggerHaptic('light')}
                      className={cn(
                        "flex items-center gap-2 px-5 py-3 rounded-2xl text-[10px] font-black transition-all whitespace-nowrap border shrink-0 uppercase tracking-wider",
                        isSubActive 
                          ? "bg-emerald-500 text-black border-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.3)]"
                          : (theme === 'dark' ? "bg-white/5 text-white/50 border-white/5 hover:text-white" : "bg-black/5 text-black/50 border-black/5 hover:text-black")
                      )}
                    >
                      <sub.icon className="h-4 w-4" />
                      {sub.name}
                    </Link>
                  );
                })}
              </div>
            </div>
          )}

          <div className="relative max-w-7xl mx-auto flex items-center px-1 sm:px-2">
            {/* Scroll Left Button for Desktop/Notebook */}
            {navCanScrollLeft && (
              <button
                type="button"
                onClick={() => scrollNav('left')}
                className={cn(
                  "hidden sm:flex items-center justify-center absolute left-1.5 z-30 w-8 h-8 rounded-full border shadow-xl transition-all hover:scale-110 active:scale-95",
                  theme === 'dark'
                    ? "bg-zinc-900/95 text-white border-white/20 hover:bg-zinc-800"
                    : "bg-white/95 text-zinc-900 border-black/15 hover:bg-zinc-100 shadow-md"
                )}
                title="Rolar menu para esquerda"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}

            {/* Main Nav Scroll Container */}
            <div 
              ref={navScrollRef}
              onScroll={checkNavScroll}
              onMouseDown={handleNavMouseDown}
              onMouseMove={handleNavMouseMove}
              onMouseUp={handleNavMouseUpOrLeave}
              onMouseLeave={handleNavMouseUpOrLeave}
              className={cn(
                "flex-1 flex items-center overflow-x-auto py-2.5 px-3 sm:px-8 scrollbar-none [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none] select-none cursor-grab active:cursor-grabbing",
                !isNavOverflowing ? "justify-center" : "justify-start"
              )}
            >
              <div className="flex items-center gap-1 sm:gap-2.5 min-w-max">
                {navigation.map((item) => {
                  const hasSubItems = item.subItems && item.subItems.length > 0;
                  const isActive = location.pathname === item.href || 
                                   (item.href !== '/' && location.pathname.startsWith(item.href));
                  
                  const content = (
                    <>
                      {(isActive || (hasSubItems && activeSubMenu === item.name)) && (
                        <div className={cn(
                          "absolute inset-0 rounded-xl blur-[2px] border shadow-inner transition-colors",
                          theme === 'dark' ? "bg-white/10 border-white/20" : "bg-black/5 border-black/10"
                        )}></div>
                      )}
                      <item.icon className={cn(
                        "h-5 w-5 sm:h-6 sm:w-6 relative z-10 transition-all",
                        (isActive || (hasSubItems && activeSubMenu === item.name))
                          ? (theme === 'dark' ? "drop-shadow-[0_0_8px_rgba(255,255,255,0.5)]" : "drop-shadow-[0_0_8px_rgba(0,0,0,0.2)]") 
                          : "opacity-70"
                      )} />
                      <span className="text-center leading-tight tracking-wide relative z-10">{item.name}</span>
                      {(isActive || (hasSubItems && activeSubMenu === item.name)) && (
                        <div className={cn(
                          "absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full transition-colors",
                          theme === 'dark' ? "bg-white shadow-[0_0_8px_white]" : "bg-black shadow-[0_0_8px_black]"
                        )}></div>
                      )}
                    </>
                  );

                  const itemClassName = cn(
                    "flex flex-col items-center justify-center gap-1.5 min-w-[76px] sm:min-w-[94px] p-2 sm:p-2.5 rounded-xl text-[10px] sm:text-xs font-bold transition-all duration-300 relative group shrink-0",
                    (isActive || (hasSubItems && activeSubMenu === item.name))
                      ? (theme === 'dark' ? "text-white scale-105" : "text-black scale-105")
                      : (theme === 'dark' ? "text-white/40 hover:text-white/70" : "text-black/40 hover:text-black/70")
                  );

                  return (
                    <Link
                      key={item.name}
                      to={item.href}
                      data-active={isActive ? "true" : "false"}
                      onClick={(e) => {
                        if (hasDraggedNav.current) {
                          e.preventDefault();
                          return;
                        }
                        triggerHaptic('light');
                        if (hasSubItems) {
                          setActiveSubMenu(activeSubMenu === item.name ? null : item.name);
                        }
                      }}
                      className={itemClassName}
                    >
                      {content}
                    </Link>
                  );
                })}
              </div>
            </div>

            {/* Scroll Right Button for Desktop/Notebook */}
            {navCanScrollRight && (
              <button
                type="button"
                onClick={() => scrollNav('right')}
                className={cn(
                  "hidden sm:flex items-center justify-center absolute right-1.5 z-30 w-8 h-8 rounded-full border shadow-xl transition-all hover:scale-110 active:scale-95",
                  theme === 'dark'
                    ? "bg-zinc-900/95 text-white border-white/20 hover:bg-zinc-800"
                    : "bg-white/95 text-zinc-900 border-black/15 hover:bg-zinc-100 shadow-md"
                )}
                title="Rolar menu para direita"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </nav>
      ) : null}

      {/* Account / Sync Modal */}
      {isAuthModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div 
            className="absolute inset-0 bg-black/60 backdrop-blur-md"
            onClick={() => {
              if (!authLoading) setIsAuthModalOpen(false);
            }}
          />
          
          <div className={cn(
            "relative w-full max-w-md rounded-2xl border shadow-2xl p-6 overflow-hidden transition-all duration-300 animate-in zoom-in-95",
            theme === 'dark' 
              ? "bg-zinc-900 border-white/10 text-white" 
              : "bg-white border-black/10 text-zinc-900"
          )}>
            <button
              onClick={() => setIsAuthModalOpen(false)}
              disabled={authLoading}
              className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition"
            >
              <X className="h-5 w-5 opacity-70" />
            </button>

            {isAuthenticated ? (
              <div className="flex flex-col items-center text-center py-4">
                <div className="p-4 bg-emerald-500/10 rounded-full mb-4 border border-emerald-500/20">
                  <User className="h-10 w-10 text-emerald-400" />
                </div>
                <h3 className="text-xl font-bold mb-1">Backup na Nuvem Ativo</h3>
                <p className="text-sm opacity-70 mb-5">Seus dados e relatórios estão salvos de forma segura.</p>
                
                <div className="w-full text-left p-3 rounded-xl mb-6 text-xs font-mono break-all dark:bg-white/5 bg-black/5 border dark:border-white/10 border-black/10">
                  <span className="opacity-50 block mb-0.5 text-[10px]">EMAIL VINCULADO</span>
                  {user?.email}
                </div>

                <button
                  onClick={async () => {
                    setAuthLoading(true);
                    try {
                      await logout();
                      toast.success('Desconectado com sucesso!');
                      setIsAuthModalOpen(false);
                    } catch (e) {
                      toast.error('Erro ao desconectar.');
                    } finally {
                      setAuthLoading(false);
                    }
                  }}
                  disabled={authLoading}
                  className="w-full py-3 bg-red-500 hover:bg-red-600 text-white font-semibold rounded-xl flex items-center justify-center gap-2 transition duration-200"
                >
                  <LogOut className="h-4 w-4" />
                  Sair da Conta
                </button>
              </div>
            ) : (
              <div>
                <h3 className="text-xl font-bold mb-1 text-center">
                  {isSignUpMode ? 'Criar Nova Conta' : 'Sincronizar Cloud'}
                </h3>
                <p className="text-xs opacity-60 text-center mb-6">
                  {isSignUpMode 
                    ? 'Registre-se para salvar seus preços, clientes e notas com segurança na nuvem.' 
                    : 'Acesse de qualquer lugar e recupere seus clientes, vendas e tabela de preços.'}
                </p>

                <form onSubmit={async (e) => {
                  e.preventDefault();
                  if (!authEmail || !authPassword) {
                    toast.error('Por favor, preencha todos os campos!');
                    return;
                  }
                  setAuthLoading(true);
                  try {
                    let result;
                    if (isSignUpMode) {
                      result = await signUp(authEmail, authPassword);
                      if (result.error) throw result.error;
                      toast.success('Conta criada e sincronizada com sucesso!');
                    } else {
                      result = await login(authEmail, authPassword);
                      if (result.error) throw result.error;
                      toast.success('Login efetuado e banco de dados sincronizado!');
                    }
                    setIsAuthModalOpen(false);
                    // Force refresh queries
                    window.location.reload();
                  } catch (err: any) {
                    console.error(err);
                    toast.error(err.message || 'Erro ao processar requisição.');
                  } finally {
                    setAuthLoading(false);
                  }
                }} className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold mb-1 opacity-70 uppercase tracking-wider">E-mail</label>
                    <input
                      type="email"
                      value={authEmail}
                      onChange={e => setAuthEmail(e.target.value)}
                      placeholder="seuemail@exemplo.com"
                      required
                      className="w-full p-3 rounded-xl border dark:bg-white/5 bg-black/5 dark:border-white/10 border-black/10 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 transition font-medium"
                    />
                  </div>

                   <div>
                    <label className="block text-xs font-semibold mb-1 opacity-70 uppercase tracking-wider">Senha</label>
                    <div className="relative">
                      <input
                        type={showAuthPassword ? 'text' : 'password'}
                        value={authPassword}
                        onChange={e => setAuthPassword(e.target.value)}
                        placeholder="••••••••"
                        required
                        className="w-full p-3 pr-10 rounded-xl border dark:bg-white/5 bg-black/5 dark:border-white/10 border-black/10 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 transition font-medium"
                      />
                      <button
                        type="button"
                        onClick={() => setShowAuthPassword(!showAuthPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                        tabIndex={-1}
                      >
                        {showAuthPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={authLoading}
                    className="w-full py-3 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white font-semibold rounded-xl shadow-lg transition duration-200 mt-2"
                  >
                    {authLoading ? 'Processando...' : (isSignUpMode ? 'Cadastrar e Conectar' : 'Entrar e Sincronizar')}
                  </button>
                </form>

                <div className="mt-5 text-center text-xs">
                  <button
                    onClick={() => setIsSignUpMode(!isSignUpMode)}
                    className="text-emerald-500 hover:underline font-bold"
                  >
                    {isSignUpMode ? 'Já tem uma conta? Fazer Login' : 'Não tem uma conta? Cadastre-se'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Notification Guide Modal */}
      {isNotifGuideOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div 
            className="absolute inset-0 bg-black/60 backdrop-blur-md"
            onClick={() => setIsNotifGuideOpen(false)}
          />
          
          <div className={cn(
            "relative w-full max-w-lg rounded-2xl border shadow-2xl p-6 overflow-hidden transition-all duration-300 animate-in zoom-in-95 max-h-[90vh] flex flex-col",
            theme === 'dark' 
              ? "bg-zinc-900 border-white/10 text-white" 
              : "bg-white border-black/10 text-zinc-900"
          )}>
            <button
              onClick={() => setIsNotifGuideOpen(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-black/10 dark:hover:bg-white/10 transition cursor-pointer"
            >
              <X className="h-5 w-5 opacity-70" />
            </button>

            <div className="flex items-center gap-2 mb-4">
              <div className="p-2 bg-emerald-500/10 rounded-lg text-emerald-500">
                <Bell className="h-5 w-5" />
              </div>
              <div className="text-left">
                <h3 className="text-lg font-bold">Como Ativar Notificações</h3>
                <p className="text-xs opacity-60">Siga as instruções para liberar alertas no seu celular</p>
              </div>
            </div>

            {/* Check if inside iframe warning */}
            {typeof window !== 'undefined' && window.self !== window.top && (
              <div className="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-500 text-left flex gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <strong className="block mb-0.5 text-amber-400">Aviso: Painel de Testes do Sistema (Iframe)</strong>
                  Você está visualizando o app em uma janela simulada de desenvolvimento. Navegadores bloqueiam solicitações de notificação por segurança aqui.
                  <button 
                    onClick={() => {
                      window.open(window.location.href, '_blank');
                    }}
                    className="mt-2 flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-black rounded-lg transition cursor-pointer"
                  >
                    <ExternalLink className="h-3 w-3" />
                    ABRIR EM NOVA ABA (CELULAR / PC)
                  </button>
                </div>
              </div>
            )}

            <div className="overflow-y-auto pr-1 flex-1 space-y-4 text-left custom-scrollbar text-sm">
              <div className="border-b dark:border-white/10 border-black/10 pb-4">
                <h4 className="font-bold text-emerald-500 flex items-center gap-1.5 mb-2">
                  <Smartphone className="h-4 w-4" /> 
                  Celular Android (Chrome, Samsung Internet)
                </h4>
                <ol className="list-decimal list-inside space-y-1.5 pl-1 text-xs opacity-90">
                  <li>No topo direito do navegador, toque nos <strong>três pontinhos (Menu)</strong>.</li>
                  <li>Vá em <strong>Configurações</strong> e procure por <strong>Configurações do site</strong>.</li>
                  <li>Toque em <strong>Notificações</strong>.</li>
                  <li>Se estiver em "Bloqueado", altere para "Permitido". Se houver uma lista de sites, procure por este link e clique em <strong>Permitir Notificações</strong>.</li>
                </ol>
              </div>

              <div className="border-b dark:border-white/10 border-black/10 pb-4">
                <h4 className="font-bold text-emerald-500 flex items-center gap-1.5 mb-2">
                  <User className="h-4 w-4" /> 
                  iPhone / iOS (Safari)
                </h4>
                <div className="space-y-2 text-xs opacity-90 pl-1">
                  <p>O iOS (sistema do iPhone) exige que você adicione o aplicativo à sua <strong>Tela de Início</strong> para permitir avisos nativos:</p>
                  <ol className="list-decimal list-inside space-y-1.5">
                    <li>No Safari, toque no botão de <strong>Compartilhar</strong> (ícone de quadrado com uma seta para cima na barra inferior).</li>
                    <li>Role para baixo e selecione <strong>Adicionar à Tela de Início</strong> (Add to Home Screen).</li>
                    <li>Abra o aplicativo através do novo ícone criado na tela de aplicativos do seu iPhone.</li>
                    <li>Abra o painel de notificações e toque em <strong>ATIVAR NOTIFICAÇÕES</strong> novamente.</li>
                  </ol>
                </div>
              </div>

              <div>
                <h4 className="font-bold text-emerald-500 flex items-center gap-1.5 mb-2">
                  <SettingsIcon className="h-4 w-4" /> 
                  Computador (Chrome, Edge, Firefox)
                </h4>
                <ol className="list-decimal list-inside space-y-1.5 pl-1 text-xs opacity-90">
                  <li>Na barra de endereços (onde fica o link), clique no <strong>ícone de cadeado</strong> que fica do lado esquerdo do endereço.</li>
                  <li>Ative a opção de <strong>Notificações</strong> (mude para "Permitir").</li>
                  <li>Atualize a página do aplicativo e clique em <strong>ATIVAR NOTIFICAÇÕES</strong> novamente.</li>
                </ol>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t dark:border-white/10 border-black/10 flex justify-end">
              <button
                onClick={() => setIsNotifGuideOpen(false)}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl transition cursor-pointer shadow-md"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sync Diagnostic Modal Panel (lazy loaded only when opened) */}
      {isDiagnosticOpen && (
        <Suspense fallback={null}>
          <SyncDiagnosticModal isOpen={isDiagnosticOpen} onClose={() => setIsDiagnosticOpen(false)} />
        </Suspense>
      )}

    </div>
  );
}

