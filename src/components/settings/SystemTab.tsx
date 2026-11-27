import React, { useState, useEffect } from 'react';
import {
  Sliders, RefreshCw, Database, Search, Plus,
  CheckCircle2, Cloud, HardDrive, Cpu, ShieldCheck, Trash2, Upload
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { Capacitor } from '@capacitor/core';
import { PlatformBridge } from '../../integrations/platform';
import { db, checkD1CloudHealth, getCloudApiUrl, markCloudApiStatus } from '../../services/db';
import { replaySyncQueue } from '../../services/syncQueue';
import { triggerRealtimeSyncNow, getRealtimeStatus } from '../../services/realtime';
import { setCustomAppDomain, getCustomAppDomain } from '../../utils/url';

interface SystemTabProps {
  onFixDuplicates: () => Promise<void>;
  onSeedExample: () => Promise<void>;
  onRestoreOriginalNotes: () => Promise<void>;
  onOpenStorageExplorer: () => void;
  cloudStats: any;
  isRestoring: boolean;
  totalClients: number;
  totalSales: number;
  totalInventory: number;
}

export default function SystemTab({
  onFixDuplicates,
  onSeedExample,
  onRestoreOriginalNotes,
  onOpenStorageExplorer,
  cloudStats,
  isRestoring,
  totalClients,
  totalSales,
  totalInventory
}: SystemTabProps) {
  const [isFixing, setIsFixing] = useState(false);
  const isAndroidNative = Capacitor.isNativePlatform();
  const isWindowsExe = PlatformBridge.isWindows();

  const [cloudUrlInput, setCloudUrlInput] = useState(() => {
    try {
      const saved = localStorage.getItem('custom_cloud_server_url') || getCustomAppDomain() || '';
      if (saved) return saved;
      if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
        return window.location.origin;
      }
      return 'https://godshop.pages.dev';
    } catch {
      return 'https://godshop.pages.dev';
    }
  });

  const [isD1Connected, setIsD1Connected] = useState<boolean>(getRealtimeStatus());
  const [d1Latency, setD1Latency] = useState<number | null>(null);
  const [d1DatabaseName, setD1DatabaseName] = useState<string>('godshop-db');
  const [isTestingCloud, setIsTestingCloud] = useState(false);
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  const checkLiveCloudStatus = async () => {
    const health = await checkD1CloudHealth();
    setIsD1Connected(health.ok);
    setD1Latency(health.latencyMs ?? null);
    if (health.database) setD1DatabaseName(health.database);
    return health;
  };

  useEffect(() => {
    checkLiveCloudStatus();
    const onStatus = (e: any) => {
      if (e?.detail && typeof e.detail.connected === 'boolean') {
        setIsD1Connected(e.detail.connected);
      }
    };
    window.addEventListener('supabase_realtime_status', onStatus);
    return () => window.removeEventListener('supabase_realtime_status', onStatus);
  }, []);

  const handleSaveCloudflare = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = cloudUrlInput.trim().replace(/\/+$/, '');
    if (cleaned && !/^https?:\/\/.+/i.test(cleaned)) {
      toast.error('Informe uma URL válida começando com https:// (ex: https://godshop.pages.dev).');
      return;
    }

    setIsTestingCloud(true);
    try {
      if (cleaned) {
        localStorage.setItem('custom_cloud_server_url', cleaned);
        setCustomAppDomain(cleaned);
      } else {
        localStorage.removeItem('custom_cloud_server_url');
        setCustomAppDomain('');
      }
      markCloudApiStatus(true);

      const health = await checkLiveCloudStatus();
      window.dispatchEvent(new CustomEvent('cloud_config_updated'));

      if (health.ok) {
        await replaySyncQueue();
        await db.pushToCloud(true);
        await db.pullFromCloud(true);
        triggerRealtimeSyncNow();
        toast.success(`Conectado ao Cloudflare D1 (${health.database || 'godshop-db'}) em ${health.latencyMs ?? 0}ms! Sincronização em tempo real ativa.`);
      } else {
        toast.warning(`URL salva (${cleaned || getCloudApiUrl('')}), porém o endpoint D1 retornou: ${health.error || 'indisponível no momento'}.`);
      }
    } catch (err: any) {
      toast.error('Erro ao conectar ao Cloudflare: ' + (err?.message || err));
    } finally {
      setIsTestingCloud(false);
    }
  };

  const handleResetCloudflare = async () => {
    localStorage.removeItem('custom_cloud_server_url');
    setCustomAppDomain('');
    const fallbackUrl =
      typeof window !== 'undefined' && window.location.origin.startsWith('http')
        ? window.location.origin
        : 'https://godshop.pages.dev';
    setCloudUrlInput(fallbackUrl);
    markCloudApiStatus(true);
    window.dispatchEvent(new CustomEvent('cloud_config_updated'));
    await checkLiveCloudStatus();
    toast.success('Endereço restaurado para o servidor padrão!');
  };

  const handleTestCloudflare = async () => {
    setIsTestingCloud(true);
    try {
      const health = await checkLiveCloudStatus();
      if (health.ok) {
        toast.success(
          `Conexão com Cloudflare D1 (${health.database || 'godshop-db'}) ativa em ${health.latencyMs ?? 0}ms! Tempo real operando.`
        );
      } else {
        toast.warning(`Cloudflare D1 ainda não respondeu: ${health.error || 'Verifique o binding DB -> godshop-db no Cloudflare Pages.'}`);
      }
    } catch (e: any) {
      toast.error('Erro ao testar conexão: ' + (e?.message || e));
    } finally {
      setIsTestingCloud(false);
    }
  };

  const handleSyncEverythingNow = async () => {
    setIsSyncingNow(true);
    try {
      await replaySyncQueue();
      const pushRes = await db.pushToCloud(true);
      const pullRes = await db.pullFromCloud(true);
      triggerRealtimeSyncNow();
      await checkLiveCloudStatus();
      if (pushRes.success || pullRes.success) {
        toast.success('Banco Cloudflare D1 sincronizado nos dois sentidos!');
      } else {
        toast.warning(pullRes.message || pushRes.message || 'Sincronizado apenas localmente.');
      }
    } catch (e: any) {
      toast.error('Falha na sincronização: ' + (e?.message || e));
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleFixDuplicatesClick = async () => {
    setIsFixing(true);
    try {
      await onFixDuplicates();
    } finally {
      setIsFixing(false);
    }
  };

  const handleClearLocalCache = () => {
    if (confirm('Deseja limpar os logs de disparos anteriores e caches temporários de navegação? Os dados principais (clientes, estoque e vendas) NÃO serão apagados.')) {
      localStorage.removeItem('auto_sent_logs');
      localStorage.removeItem('auto_cache_debug');
      toast.success('Logs e caches temporários limpos com sucesso!');
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-blue-500/10 via-indigo-500/10 to-purple-500/10 border border-blue-500/20 p-5 rounded-2xl flex flex-col md:flex-row gap-4 items-start md:items-center justify-between shadow-sm">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-blue-500/20 text-blue-400">
              <Sliders className="h-5 w-5" />
            </span>
            <h2 className="text-lg font-bold text-foreground">
              Sistema, Diagnóstico & Nuvem Cloudflare D1
            </h2>
          </div>
          <p className="text-xs text-muted-foreground max-w-2xl leading-relaxed">
            Painel técnico da GODSHOP conectado ao banco SQLite Cloudflare D1 ({d1DatabaseName}). Monitore a sincronização em tempo real,
            corrija duplicatas e execute diagnósticos completos.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="px-3 py-1.5 rounded-full text-xs font-bold border flex items-center gap-1.5 bg-muted/40 border-border">
            <span className={cn("h-2 w-2 rounded-full", isD1Connected ? "bg-emerald-400 animate-pulse" : "bg-amber-400")} />
            {isD1Connected ? 'Nuvem Cloudflare D1 Ativa ⚡' : 'Modo Offline / Local'}
          </span>
        </div>
      </div>

      {/* Database Metrics Overview */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-card border rounded-xl p-4 shadow-sm space-y-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
            Clientes Cadastrados
          </span>
          <div className="text-2xl font-black text-foreground">
            {totalClients}
          </div>
          <span className="text-[11px] text-emerald-400 font-semibold block">
            {cloudStats?.clients !== undefined ? `${cloudStats.clients} na nuvem D1` : 'Sincronizados e ativos'}
          </span>
        </div>

        <div className="bg-card border rounded-xl p-4 shadow-sm space-y-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
            Vendas & Carnês
          </span>
          <div className="text-2xl font-black text-foreground">
            {totalSales}
          </div>
          <span className="text-[11px] text-blue-400 font-semibold block">
            {cloudStats?.sales !== undefined ? `${cloudStats.sales} na nuvem D1` : 'Contratos emitidos'}
          </span>
        </div>

        <div className="bg-card border rounded-xl p-4 shadow-sm space-y-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
            Itens em Estoque
          </span>
          <div className="text-2xl font-black text-foreground">
            {totalInventory}
          </div>
          <span className="text-[11px] text-indigo-400 font-semibold block">
            iPhones, Consoles & Mimos
          </span>
        </div>

        <div className="bg-card border rounded-xl p-4 shadow-sm space-y-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
            Ambiente de Execução
          </span>
          <div className="text-lg font-black text-foreground truncate">
            {isWindowsExe ? 'Windows (.exe)' : isAndroidNative ? 'Android (APK)' : 'Navegador Web / PWA'}
          </div>
          <span className="text-[11px] text-muted-foreground block">
            {isWindowsExe ? 'Electron Desktop' : isAndroidNative ? 'Capacitor Mobile' : 'Cloudflare Pages'}
          </span>
        </div>
      </div>

      {/* Database Maintenance Tools */}
      <div className="bg-card border rounded-xl p-6 shadow-sm space-y-5">
        <div className="border-b border-border/50 pb-3">
          <h3 className="text-base font-bold text-foreground flex items-center gap-2">
            <HardDrive className="h-5 w-5 text-emerald-400" />
            Auxiliares & Ferramentas de Banco de Dados
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Ferramentas seguras para manutenção periódica, correção de dados e testes.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Card: Corrigir Duplicatas */}
          <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-3 flex flex-col justify-between">
            <div className="space-y-1">
              <span className="font-bold text-xs text-amber-400 flex items-center gap-1.5">
                <RefreshCw className={cn("h-4 w-4", isFixing && "animate-spin")} />
                Corrigir Duplicatas
              </span>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Varre o banco procurando clientes com mesmo CPF/telefone e funde os cadastros sem perder compras.
              </p>
            </div>
            <button
              type="button"
              disabled={isFixing}
              onClick={handleFixDuplicatesClick}
              className="w-full bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs py-2 px-3 rounded-lg transition cursor-pointer shadow flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", isFixing && "animate-spin")} />
              {isFixing ? 'Corrigindo...' : 'Executar Correção'}
            </button>
          </div>

          {/* Card: Carregar Clientes Exemplo */}
          <div className="p-4 rounded-xl border border-border bg-muted/20 space-y-3 flex flex-col justify-between">
            <div className="space-y-1">
              <span className="font-bold text-xs text-foreground flex items-center gap-1.5">
                <Plus className="h-4 w-4 text-primary" />
                Dados de Exemplo
              </span>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Popula o banco com clientes e produtos de teste para demonstração rápida do fluxo do app.
              </p>
            </div>
            <button
              type="button"
              onClick={onSeedExample}
              className="w-full bg-white/5 hover:bg-white/10 text-foreground border border-white/10 font-bold text-xs py-2 px-3 rounded-lg transition cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              Carregar Exemplos
            </button>
          </div>

          {/* Card: Restaurar Notas Originais */}
          <div className="p-4 rounded-xl border border-border bg-muted/20 space-y-3 flex flex-col justify-between">
            <div className="space-y-1">
              <span className="font-bold text-xs text-foreground flex items-center gap-1.5">
                <Database className="h-4 w-4 text-amber-400" />
                Restaurar Notas
              </span>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Restaura os termos de garantia padrão e notas fiscais de exemplo da GODSHOP.
              </p>
            </div>
            <button
              type="button"
              disabled={isRestoring}
              onClick={onRestoreOriginalNotes}
              className="w-full bg-amber-500 hover:bg-amber-600 text-black font-extrabold text-xs py-2 px-3 rounded-lg transition cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Database className="h-3.5 w-3.5" />
              {isRestoring ? 'Restaurando...' : 'Restaurar Notas'}
            </button>
          </div>

          {/* Card: Storage Explorer */}
          <div className="p-4 rounded-xl border border-blue-500/30 bg-blue-500/5 space-y-3 flex flex-col justify-between">
            <div className="space-y-1">
              <span className="font-bold text-xs text-blue-400 flex items-center gap-1.5">
                <Search className="h-4 w-4" />
                Storage Explorer
              </span>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Inspeciona diretamente os registros locais e dados do dispositivo com busca avançada.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenStorageExplorer}
              className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs py-2 px-3 rounded-lg transition cursor-pointer shadow flex items-center justify-center gap-1.5"
            >
              <Search className="h-3.5 w-3.5" />
              Abrir Explorador
            </button>
          </div>
        </div>
      </div>

      {/* Cloudflare Pages & D1 Live Connection Config Card */}
      <div className="bg-card border rounded-xl p-6 shadow-sm space-y-4">
        <div className="border-b border-border/50 pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-foreground flex items-center gap-2">
              <Cloud className="h-5 w-5 text-sky-400" />
              Conexão em Tempo Real — Cloudflare Pages & Banco D1
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Vincule seu app Web, APK Android e Executável diretamente ao banco SQLite D1 ({d1DatabaseName}) na Cloudflare em tempo real.
            </p>
          </div>
          <span className={cn(
            "px-2.5 py-1 rounded-full text-[10px] font-bold border self-start sm:self-center",
            isD1Connected
              ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
              : "bg-amber-500/10 text-amber-400 border-amber-500/30"
          )}>
            {isD1Connected ? `Conectado ao D1${d1Latency !== null ? ` (${d1Latency}ms)` : ''}` : 'Verificando / Local'}
          </span>
        </div>

        <form onSubmit={handleSaveCloudflare} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-foreground block">
                URL do Servidor Cloudflare Pages
              </label>
              <input
                type="text"
                placeholder="https://godshop.pages.dev"
                value={cloudUrlInput}
                onChange={(e) => setCloudUrlInput(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border bg-background text-foreground text-xs font-mono focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
              <p className="text-[10px] text-muted-foreground">
                Endereço padrão do projeto no Cloudflare Pages para sincronização automática entre dispositivos e links públicos.
              </p>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-foreground block">
                Binding / Banco SQLite Cloudflare D1
              </label>
              <div className="w-full px-3.5 py-2 rounded-xl border bg-muted/30 text-foreground text-xs font-mono flex items-center justify-between">
                <span>DB → {d1DatabaseName}</span>
                <span className={cn("text-[10px] font-bold", isD1Connected ? "text-emerald-400" : "text-amber-400")}>
                  {isD1Connected ? 'ONLINE ⚡' : 'STANDBY'}
                </span>
              </div>
              <p className="text-[10px] text-muted-foreground">
                Rota ativa: <span className="font-mono text-sky-400">{getCloudApiUrl('/api/cloud-db')}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="submit"
              disabled={isTestingCloud}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition cursor-pointer shadow flex items-center gap-1.5 disabled:opacity-50"
            >
              <Cloud className="h-4 w-4" />
              Salvar e Conectar Cloudflare
            </button>
            <button
              type="button"
              disabled={isTestingCloud}
              onClick={handleTestCloudflare}
              className="px-4 py-2 rounded-xl border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 font-bold text-xs transition cursor-pointer flex items-center gap-1.5"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", isTestingCloud && "animate-spin")} />
              Testar Conexão D1 Agora
            </button>
            <button
              type="button"
              disabled={isSyncingNow}
              onClick={handleSyncEverythingNow}
              className="px-4 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 font-bold text-xs transition cursor-pointer flex items-center gap-1.5"
            >
              <Upload className={cn("h-3.5 w-3.5", isSyncingNow && "animate-bounce")} />
              {isSyncingNow ? 'Sincronizando...' : 'Sincronizar Tudo Agora'}
            </button>
            <button
              type="button"
              onClick={handleResetCloudflare}
              className="px-4 py-2 rounded-xl border bg-muted hover:bg-muted/80 text-foreground font-bold text-xs transition cursor-pointer"
            >
              Restaurar Padrão
            </button>
          </div>
        </form>
      </div>

      {/* Diagnostics and Cache Card */}
      <div className="grid gap-6 md:grid-cols-2">
        <div className="bg-card border rounded-xl p-6 shadow-sm space-y-4 flex flex-col justify-between">
          <div>
            <h3 className="text-base font-bold text-foreground flex items-center gap-2 mb-2">
              <Cpu className="h-5 w-5 text-indigo-400" />
              Diagnóstico do Ambiente
            </h3>
            <p className="text-xs text-muted-foreground mb-4">
              Informações do runtime atual da aplicação:
            </p>

            <div className="space-y-2 text-xs bg-muted/20 p-3.5 rounded-xl border border-border/50">
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Plataforma:</span>
                <span className="font-mono font-bold text-foreground">{isAndroidNative ? 'Android Nativo' : isWindowsExe ? 'Windows Desktop' : 'Web Browser'}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Framework:</span>
                <span className="font-mono font-bold text-foreground">React 18 + Vite</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Engine de Dados:</span>
                <span className="font-mono font-bold text-foreground">IndexedDB + Cloudflare D1 SQLite</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Storage Local:</span>
                <span className="font-mono font-bold text-emerald-400">Ativo e Gravável</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClearLocalCache}
            className="w-full bg-muted hover:bg-muted/80 text-foreground py-2 px-3 rounded-xl text-xs font-semibold transition flex items-center justify-center gap-2 cursor-pointer border border-border/50"
          >
            <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
            Limpar Cache Temporário e Logs
          </button>
        </div>

        <div className="bg-card border rounded-xl p-6 shadow-sm space-y-4 flex flex-col justify-between">
          <div>
            <h3 className="text-base font-bold text-foreground flex items-center gap-2 mb-2">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              Segurança e Integridade dos Dados
            </h3>
            <p className="text-xs text-muted-foreground mb-4">
              Seus dados são salvos com persistência local garantida no aparelho e sincronizados em tempo real com o banco Cloudflare D1.
            </p>

            <div className="space-y-2 text-xs bg-muted/20 p-3.5 rounded-xl border border-border/50">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <strong>Backup Offline:</strong> O sistema continua funcionando 100% mesmo se a internet cair e reenvia tudo ao reconectar.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  <strong>Integridade Cadastral:</strong> Clientes, parcelas e vendas são mesclados de forma atômica no D1 SQLite.
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleTestCloudflare}
            disabled={isTestingCloud}
            className="w-full bg-emerald-600 hover:bg-emerald-500 text-white py-2 px-3 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer shadow disabled:opacity-50"
          >
            <CheckCircle2 className="h-4 w-4" />
            {isTestingCloud ? 'Verificando D1...' : 'Executar Diagnóstico do Sistema'}
          </button>
        </div>
      </div>
    </div>
  );
}
