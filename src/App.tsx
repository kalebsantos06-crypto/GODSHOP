/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, Suspense, lazy, ComponentType } from 'react';
import { HashRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { Toaster } from 'sonner';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuth, AuthProvider } from './types/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './components/Layout';

const CHUNK_RELOAD_STORAGE_KEY = 'godshop_chunk_reload_at';

function isChunkLoadError(error: unknown): boolean {
  const msg = String((error as any)?.message || error || '').toLowerCase();
  return (
    msg.includes('dynamically imported module') ||
    msg.includes('failed to fetch') ||
    msg.includes('importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('loading chunk') ||
    msg.includes('outdated optimize dep')
  );
}

// Helper to safely lazy load route chunks with progressive backoff retry and clean reload recovery
function lazyWithRetry<T extends ComponentType<any>>(
  componentImport: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    const delays = [350, 900, 1600];
    let lastError: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        return await componentImport();
      } catch (error) {
        lastError = error;
        if (attempt < delays.length) {
          const jitter = Math.floor(Math.random() * 200);
          await new Promise((r) => setTimeout(r, delays[attempt] + jitter));
        }
      }
    }

    if (typeof window !== 'undefined' && isChunkLoadError(lastError)) {
      try {
        const lastReload = Number(sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) || '0');
        const now = Date.now();
        if (!lastReload || now - lastReload > 15000) {
          sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
          window.location.reload();
          // Keep Suspense fallback active while browser reloads cleanly
          return await new Promise<{ default: T }>(() => {});
        }
      } catch {}
    }

    throw lastError;
  });
}

// Primary landing routes (Layout is statically imported above so the app shell never fails dynamic fetch)
const Dashboard = lazyWithRetry(() => import('./pages/Dashboard'));
const Login = lazyWithRetry(() => import('./pages/Login'));

// Resilient on-demand lazy loading for secondary & heavy sub-pages (prevents huge upfront module graph & 429 bursts)
const Inventory = lazyWithRetry(() => import('./pages/Products'));
const Sales = lazyWithRetry(() => import('./pages/Sales'));
const Clients = lazyWithRetry(() => import('./pages/Clients'));
const GuaranteeNote = lazyWithRetry(() => import('./pages/GuaranteeNote'));
const ClientSignature = lazyWithRetry(() => import('./pages/ClientSignature'));
const ClientRemoteRegister = lazyWithRetry(() => import('./pages/ClientRemoteRegister'));
const ConsolesStock = lazyWithRetry(() => import('./pages/ConsolesStock'));
const GiftsAndAccessories = lazyWithRetry(() => import('./pages/GiftsAndAccessories'));
const Invoices = lazyWithRetry(() => import('./pages/Invoices'));
const Suppliers = lazyWithRetry(() => import('./pages/Suppliers'));
const PriceTable = lazyWithRetry(() => import('./pages/PriceTable'));
const Settings = lazyWithRetry(() => import('./pages/Settings'));
const UsersPage = lazyWithRetry(() => import('./pages/Users'));
const Notes = lazyWithRetry(() => import('./pages/Notes'));
const ProfitManagement = lazyWithRetry(() => import('./pages/ProfitManagement'));
const Collections = lazyWithRetry(() => import('./pages/Collections'));
const FiscalHub = lazyWithRetry(() => import('./pages/fiscal/FiscalHub'));

// High performance Query Client configuration with intelligent caching
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      refetchOnMount: false,
      refetchOnReconnect: 'always',
      staleTime: 5 * 60 * 1000, // 5 minutes stale time for lightning-fast tab switching
      gcTime: 30 * 60 * 1000,    // 30 minutes garbage collection time
      retry: 1,
    },
  },
});

// Zero-dependency instant loading placeholder so initial boot renders immediately
function PageLoadingFallback() {
  return (
    <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-6 text-slate-100">
      <div className="mb-3 text-2xl font-black tracking-[0.2em] text-white">
        GOD<span className="font-thin text-emerald-400">SHOP</span>
      </div>
      <div className="flex items-center gap-2 mb-2">
        <div className="w-4 h-4 rounded-full border-2 border-emerald-500/30 border-t-emerald-400 animate-spin" />
        <span className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-400">
          Carregando tela...
        </span>
      </div>
    </div>
  );
}

let initialBootHandled = false;

function handleInitialRedirects() {
  if (typeof window === 'undefined') return;

  const pathname = window.location.pathname || '';
  const search = window.location.search || '';
  const hash = window.location.hash || '';

  // Safely translate path-based links for client self-registration or client signature into hash routes without page reload
  if (pathname.startsWith('/cadastro-cliente')) {
    window.history.replaceState(null, '', `${window.location.origin}/#/cadastro-cliente${search}`);
    return;
  }
  if (pathname.startsWith('/assinar')) {
    window.history.replaceState(null, '', `${window.location.origin}/#${pathname}${search}`);
    return;
  }

  // Preserve standalone public/auth/guarantee deep links on boot, otherwise always start on Dashboard (#/)
  const isPreservedDeepLink =
    hash.startsWith('#/assinar') ||
    hash.startsWith('#/cadastro-cliente') ||
    hash.startsWith('#/guarantee') ||
    hash.startsWith('#/login');

  if (!isPreservedDeepLink && hash !== '#/') {
    window.history.replaceState(null, '', `${window.location.origin}${window.location.pathname || '/'}#/`);
  }
}

// Run initial check once on script parse
handleInitialRedirects();

function AppContent() {
  const { user, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  // Update browser tab title based on current active screen
  useEffect(() => {
    const titles: Record<string, string> = {
      '/': 'GODSHOP | Dashboard',
      '/inventory': 'GODSHOP | Estoque iPhones',
      '/consoles': 'GODSHOP | Eletrônicos & Consoles',
      '/gifts': 'GODSHOP | Brindes & Acessórios',
      '/sales': 'GODSHOP | Registro de Vendas',
      '/profits': 'GODSHOP | Gestão dos Lucros',
      '/collections': 'GODSHOP | Cobrança & Inadimplência',
      '/clients': 'GODSHOP | Clientes',
      '/suppliers': 'GODSHOP | Fornecedores',
      '/prices': 'GODSHOP | Tabela de Preços',
      '/notes': 'GODSHOP | Anotações & Áudios',
      '/users': 'GODSHOP | Gestão de Usuários',
      '/settings': 'GODSHOP | Configurações',
      '/fiscal': 'GODSHOP | Módulo Fiscal NF-e',
      '/invoices': 'GODSHOP | Carnês & Boletos',
      '/login': 'GODSHOP | Acesso ao Sistema',
      '/cadastro-cliente': 'GODSHOP | Cadastro de Cliente',
    };

    const path = location.pathname;
    let pageTitle = titles[path];
    if (!pageTitle) {
      if (path.startsWith('/guarantee')) pageTitle = 'GODSHOP | Termo de Garantia';
      else if (path.startsWith('/assinar')) pageTitle = 'GODSHOP | Assinatura Digital';
      else if (path.startsWith('/fiscal')) pageTitle = 'GODSHOP | Módulo Fiscal NF-e';
      else pageTitle = 'GODSHOP - Sistema de Gestão';
    }

    document.title = pageTitle;
  }, [location.pathname]);

  // Ensure fresh app start/reload always opens on Dashboard without interfering with subsequent tab clicks
  useEffect(() => {
    if (initialBootHandled) return;
    initialBootHandled = true;
    const isPreservedRoute =
      location.pathname.startsWith('/assinar') ||
      location.pathname.startsWith('/cadastro-cliente') ||
      location.pathname.startsWith('/guarantee') ||
      location.pathname === '/login';
    if (!isPreservedRoute && location.pathname !== '/') {
      navigate('/', { replace: true });
    }
  }, [location.pathname, navigate]);

  // Initialize Supabase Real-time synchronization shortly after first paint (only when authenticated)
  useEffect(() => {
    if (!isAuthenticated) return;
    let cleanup: (() => void) | null = null;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const { initRealtimeSync } = await import('./services/realtime');
        if (active) {
          cleanup = initRealtimeSync(queryClient);
        }
      } catch (e) {
        console.warn('[Startup] Deferred realtime init warning:', e);
      }
    }, 900);
    return () => {
      active = false;
      clearTimeout(timer);
      if (cleanup) cleanup();
    };
  }, [isAuthenticated]);

  // Multi-device Cloud Sync & Background Execution Engine (APK & Desktop) - only when authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    let isSubscribed = true;
    let isSyncing = false;
    let unbindQueueReplay: (() => void) | null = null;
    let unregisterBgSync: (() => void) | null = null;
    let interval: any = null;
    let handleFocusOrActivity: (() => void) | null = null;

    if (typeof window !== 'undefined') {
      // Pre-warm local storage cache keys for core tables synchronously (non-blocking)
      ['iphones', 'consoles', 'sales', 'clients', 'suppliers', 'prices'].forEach(table => {
        const key = `db_fallback_${table}`;
        try {
          if (!localStorage.getItem(key)) {
            localStorage.setItem(key, '[]');
          }
        } catch (e) {}
      });
    }

    const performSync = async (shouldPushIfIdle = false) => {
      if (isSyncing || !isSubscribed) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      isSyncing = true;
      try {
        const [{ db }, { replaySyncQueue, getPendingQueueLength }] = await Promise.all([
          import('./services/db'),
          import('./services/syncQueue'),
        ]);

        if (getPendingQueueLength() > 0) {
          await replaySyncQueue(true).catch(() => {});
        }

        // 1. Pull latest cloud data so all devices get all saved items immediately
        const pullRes = await db.pullFromCloud(true);
        if (pullRes.success && pullRes.hasChanged && isSubscribed) {
          [
            'sales',
            'public_sales',
            'clients',
            'pendingRemote',
            'iphones',
            'consoles',
            'suppliers',
            'prices',
            'products',
            'product_units',
            'purchases',
            'collection_snapshots',
            'collection_history',
            'notes',
            'warranty_history',
          ].forEach((key) => {
            queryClient.invalidateQueries({ queryKey: [key] });
          });
        }

        // 2. Push local state when requested or when there are pending mutations
        if (shouldPushIfIdle || getPendingQueueLength() > 0) {
          await db.pushToCloud(true);
        }
      } catch (err: any) {
        // Handled
      } finally {
        isSyncing = false;
      }
    };

    // Defer background services & offline sync queue so UI chunks complete loading first
    const bgInitTimer = setTimeout(async () => {
      if (!isSubscribed) return;
      try {
        const [{ backgroundService }, { initSyncQueueAutoReplay }] = await Promise.all([
          import('./services/backgroundService'),
          import('./services/syncQueue'),
        ]);
        if (!isSubscribed) return;

        backgroundService.init();
        unbindQueueReplay = initSyncQueueAutoReplay();
        unregisterBgSync = backgroundService.registerSyncTask(() => performSync(false));

        // Background sync heartbeat every 60 seconds when foregrounded
        interval = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          void performSync(false);
        }, 60000);

        // Responsive focus/resume sync (4s cooldown; ignore tab-hide events)
        let lastFocusSync = Date.now();
        handleFocusOrActivity = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          const now = Date.now();
          if (now - lastFocusSync > 4000) {
            lastFocusSync = now;
            void performSync(true);
          }
        };

        window.addEventListener('focus', handleFocusOrActivity);
        document.addEventListener('visibilitychange', handleFocusOrActivity);
      } catch (e) {
        console.warn('[Startup] Deferred background engine warning:', e);
      }
    }, 1100);

    // Stagger initial background pull by 1.5s so initial page render & React Query fetches don't burst together
    const initialBootTimer = setTimeout(() => {
      if (isSubscribed) {
        void performSync(false);
      }
    }, 1500);

    return () => {
      isSubscribed = false;
      clearTimeout(bgInitTimer);
      clearTimeout(initialBootTimer);
      if (interval) clearInterval(interval);
      if (unregisterBgSync) unregisterBgSync();
      if (unbindQueueReplay) unbindQueueReplay();
      if (handleFocusOrActivity) {
        window.removeEventListener('focus', handleFocusOrActivity);
        document.removeEventListener('visibilitychange', handleFocusOrActivity);
      }
    };
  }, [isAuthenticated]);

  return (
    <>
      <Toaster position="top-right" richColors />
      <Suspense fallback={<PageLoadingFallback />}>
        <ErrorBoundary>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/assinar/:id" element={<ClientSignature />} />
            <Route path="/cadastro-cliente" element={<ClientRemoteRegister />} />
            <Route element={<ProtectedRoute />}>
              <Route path="/" element={<Layout />}>
                <Route index element={<Dashboard />} />
                <Route path="products" element={<Inventory />} />
                <Route path="consoles" element={<ConsolesStock />} />
                <Route path="gifts" element={<GiftsAndAccessories />} />
                <Route path="sales" element={<Sales />} />
                <Route path="profits" element={<ProfitManagement />} />
                <Route path="collections" element={<Collections />} />
                <Route path="invoices" element={<Invoices />} />
                <Route path="prices" element={<PriceTable />} />
                <Route path="notes" element={<Notes />} />
                <Route path="clients" element={<Clients />} />
                <Route path="suppliers" element={<Suppliers />} />
                <Route path="users" element={<UsersPage />} />
                <Route path="settings" element={<Settings />} />
                <Route path="guarantee/:id" element={<GuaranteeNote />} />

                {/* Fiscal Module Route */}
                <Route path="fiscal" element={<FiscalHub />} />
                <Route path="fiscal/*" element={<FiscalHub />} />
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </ErrorBoundary>
      </Suspense>
    </>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </HashRouter>
    </QueryClientProvider>
  );
}
