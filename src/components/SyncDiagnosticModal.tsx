import React, { useState, useEffect } from 'react';
import { Wifi, WifiOff, RefreshCw, CheckCircle2, AlertTriangle, Cloud, CloudOff, Database, ShieldCheck, Activity, X } from 'lucide-react';
import { getPendingQueueLength, replaySyncQueue } from '../services/syncQueue';
import { getRealtimeStatus, triggerRealtimeSyncNow } from '../services/realtime';
import { db, checkD1CloudHealth, getCloudApiUrl } from '../services/db';

interface SyncDiagnosticModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SyncDiagnosticModal: React.FC<SyncDiagnosticModalProps> = ({ isOpen, onClose }) => {
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [isD1Reachable, setIsD1Reachable] = useState<boolean | null>(null);
  const [d1Meta, setD1Meta] = useState<{ engine?: string; database?: string; latencyMs?: number; error?: string; url?: string }>({});
  const [realtimeActive, setRealtimeActive] = useState<boolean>(getRealtimeStatus());
  const [pendingCount, setPendingCount] = useState<number>(getPendingQueueLength());
  const [lastSyncTs, setLastSyncTs] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<any[]>([]);
  const [isTesting, setIsTesting] = useState(false);

  const refreshMetrics = async () => {
    setIsOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    setRealtimeActive(getRealtimeStatus());
    setPendingCount(getPendingQueueLength());

    const ts = localStorage.getItem('last_cloud_sync_ts');
    setLastSyncTs(ts ? new Date(Number(ts)).toLocaleString('pt-BR') : 'Nenhuma recente');

    try {
      const rawConflicts = localStorage.getItem('godshop_sync_conflicts');
      setConflicts(rawConflicts ? JSON.parse(rawConflicts) : []);
    } catch {
      setConflicts([]);
    }

    const health = await checkD1CloudHealth();
    setIsD1Reachable(health.ok);
    setD1Meta({
      engine: health.engine,
      database: health.database,
      latencyMs: health.latencyMs,
      error: health.error,
      url: health.url
    });
  };

  useEffect(() => {
    if (!isOpen) return;

    refreshMetrics();
    const interval = setInterval(refreshMetrics, 4000);

    const handleOnline = () => refreshMetrics();
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOnline);
    window.addEventListener('godshop_sync_queue_updated', handleOnline);
    window.addEventListener('supabase_realtime_status', handleOnline);
    window.addEventListener('cloud_sync_completed', handleOnline);

    return () => {
      clearInterval(interval);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOnline);
      window.removeEventListener('godshop_sync_queue_updated', handleOnline);
      window.removeEventListener('supabase_realtime_status', handleOnline);
      window.removeEventListener('cloud_sync_completed', handleOnline);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleManualSyncNow = async () => {
    setIsTesting(true);
    try {
      await replaySyncQueue();
      await db.pushToCloud(true);
      await db.pullFromCloud(true);
      triggerRealtimeSyncNow();
      await refreshMetrics();
    } catch (e) {
      console.warn('[Diagnostic] Sync error:', e);
    } finally {
      setIsTesting(false);
    }
  };

  const activeCloudUrl = d1Meta.url || getCloudApiUrl('');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
      <div className="relative w-full max-w-xl rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden">
        
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10 text-blue-400 border border-blue-500/20">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-bold text-lg text-white">Diagnóstico Nuvem Cloudflare D1</h3>
              <p className="text-xs text-slate-400">Conexão em tempo real entre Web (Cloudflare Pages), APK Android e EXE Windows</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content Metrics */}
        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">

          {/* Status Grid */}
          <div className="grid grid-cols-2 gap-3">

            {/* Internet Status */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-400">Rede / Internet</span>
                {isOnline ? (
                  <Wifi className="h-4 w-4 text-emerald-400" />
                ) : (
                  <WifiOff className="h-4 w-4 text-rose-400" />
                )}
              </div>
              <div className="mt-2 flex items-center gap-2">
                <div className={`h-2.5 w-2.5 rounded-full ${isOnline ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`} />
                <span className="font-bold text-sm">{isOnline ? 'Online' : 'Offline'}</span>
              </div>
            </div>

            {/* Cloudflare D1 API Status */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-400">Banco Cloudflare D1</span>
                {isD1Reachable ? (
                  <Cloud className="h-4 w-4 text-emerald-400" />
                ) : (
                  <CloudOff className="h-4 w-4 text-amber-400" />
                )}
              </div>
              <div className="mt-2 flex items-center gap-2">
                <div className={`h-2.5 w-2.5 rounded-full ${isD1Reachable ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                <span className="font-bold text-sm">
                  {isD1Reachable === null
                    ? 'Verificando...'
                    : isD1Reachable
                    ? `Conectado (${d1Meta.latencyMs ?? 0}ms)`
                    : 'Indisponível / Modo local'}
                </span>
              </div>
            </div>

            {/* Realtime D1 Sync */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-400">Tempo Real (Nuvem)</span>
                <Database className="h-4 w-4 text-blue-400" />
              </div>
              <div className="mt-2 flex items-center gap-2">
                <div className={`h-2.5 w-2.5 rounded-full ${realtimeActive || isD1Reachable ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
                <span className="font-bold text-sm">
                  {realtimeActive || isD1Reachable ? 'Ativo (D1 Live Sync ⚡)' : 'Reconectando...'}
                </span>
              </div>
            </div>

            {/* Fila Offline Pending */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-400">Fila Offline Pendente</span>
                <CheckCircle2 className="h-4 w-4 text-indigo-400" />
              </div>
              <div className="mt-2 flex items-center gap-2">
                <span className={`font-bold text-lg ${pendingCount > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                  {pendingCount} {pendingCount === 1 ? 'operação' : 'operações'}
                </span>
              </div>
            </div>

          </div>

          {/* Sync Timestamp & Endpoint Info */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2 text-xs">
            <div className="flex justify-between items-center gap-2">
              <span className="text-slate-400">Servidor Cloudflare Conectado:</span>
              <span className="font-mono text-sky-400 font-semibold truncate max-w-[260px]" title={activeCloudUrl}>
                {activeCloudUrl}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-400">Banco / Engine:</span>
              <span className="font-mono text-emerald-400 font-semibold">
                {d1Meta.database || 'godshop-db'} • {d1Meta.engine || 'cloudflare-d1-sqlite'}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-400">Última Sincronização Confirmada:</span>
              <span className="font-mono text-slate-200 font-semibold">{lastSyncTs || 'Nunca'}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-400">Armazenamento Local Primário:</span>
              <span className="font-semibold text-emerald-400 flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5" /> IndexedDB + LocalStorage (Offline-First)
              </span>
            </div>
          </div>

          {/* Recent Conflict Logs */}
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">Conflitos e Fusões Recentes Resolvidas</h4>
            {conflicts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                Nenhum conflito ou divergência detectada. Mutações sincronizadas atomicamente com o D1.
              </div>
            ) : (
              <div className="space-y-2 max-h-40 overflow-y-auto">
                {conflicts.slice(0, 5).map((log: any) => (
                  <div key={log.id} className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 text-xs">
                    <div className="flex items-center justify-between text-amber-400 font-semibold">
                      <span className="flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5" /> {log.type} ({log.table})
                      </span>
                      <span className="text-[10px] text-slate-400">{new Date(log.timestamp).toLocaleTimeString('pt-BR')}</span>
                    </div>
                    <p className="mt-1 text-slate-300">{log.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/60 px-6 py-4">
          <button
            onClick={handleManualSyncNow}
            disabled={isTesting}
            className="flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 text-xs font-bold transition-all disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isTesting ? 'animate-spin' : ''}`} />
            {isTesting ? 'Sincronizando...' : 'Testar Conexão e Sincronizar Agora'}
          </button>
          <button
            onClick={onClose}
            className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 px-4 py-2 text-xs font-semibold transition-all"
          >
            Fechar
          </button>
        </div>

      </div>
    </div>
  );
};
