import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  BellRing,
  Volume2,
  VolumeX,
  Smartphone,
  ShieldCheck,
  Users,
  CalendarClock,
  Check,
  X,
  Send,
  Lock,
  LayoutDashboard,
  Sliders,
  BatteryCharging,
  Music,
  Upload,
  Trash2,
  FileCheck,
  Minus,
  Plus,
} from 'lucide-react';
import { toast } from 'sonner';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { cn } from '../../lib/utils';
import {
  getNotificationConfig,
  saveNotificationConfig,
  NotificationSettingsConfig,
  NotificationTone,
} from '../../services/notificationPreferences';
import { notificationService } from '../../services/notificationService';
import {
  checkNotificationPermission,
  requestNotificationPermission,
  openNotificationSettings,
  setupAndroidChannels,
  isEmbeddedIframe,
  hasInAppNotificationFallback,
  authorizeInAppNotificationFallback,
} from '../../lib/pushNotifications';
import { backgroundService } from '../../services/backgroundService';
import { soundService } from '../../utils/sound';
import { PlatformBridge } from '../../integrations/platform';

interface NotificationSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId?: string;
}

const TONE_OPTIONS: Array<{ id: NotificationTone; label: string; desc: string }> = [
  { id: 'chime', label: 'Chime Suave', desc: 'Dois tons harmônicos (padrão GODSHOP)' },
  { id: 'bell', label: 'Sino Cristalino', desc: 'Toque agudo rápido e discreto' },
  { id: 'alert', label: 'Alerta Duplo', desc: 'Tom firme para cobranças urgentes' },
];

const ADVANCE_DAY_OPTIONS = [1, 2, 3, 5];

export default function NotificationSettingsModal({
  isOpen,
  onClose,
  userId,
}: NotificationSettingsModalProps) {
  const [config, setConfig] = useState<NotificationSettingsConfig>(() => getNotificationConfig());
  const [permissionGranted, setPermissionGranted] = useState<boolean>(false);
  const [isCheckingPerm, setIsCheckingPerm] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [isUploadingAudio, setIsUploadingAudio] = useState<boolean>(false);
  const [customSoundMeta, setCustomSoundMeta] = useState<{ name: string; size: number; mimeType: string } | null>(null);
  const [customAudioReady, setCustomAudioReady] = useState<boolean>(false);
  const audioInputRef = React.useRef<HTMLInputElement>(null);

  const platform = PlatformBridge.getPlatform();
  const isAndroidNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

  const [inAppAuthorized, setInAppAuthorized] = useState<boolean>(() => hasInAppNotificationFallback());
  const embeddedIframe = isEmbeddedIframe();

  useEffect(() => {
    if (!isOpen) return;
    setConfig(getNotificationConfig());
    setInAppAuthorized(hasInAppNotificationFallback());
    soundService.preloadCustomSound().then((loaded) => {
      setCustomAudioReady(Boolean(loaded?.dataUrl));
      setCustomSoundMeta(soundService.getCustomSoundInfo());
    });
    const refreshPerm = () => {
      checkNotificationPermission()
        .then((granted) => setPermissionGranted(granted))
        .catch(() => setPermissionGranted(false));
    };
    refreshPerm();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshPerm();
    };
    window.addEventListener('focus', refreshPerm);
    document.addEventListener('visibilitychange', onVisibility);

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) refreshPerm();
      })
        .then((handle) => {
          appStateHandle = handle;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('focus', refreshPerm);
      document.removeEventListener('visibilitychange', onVisibility);
      if (appStateHandle) {
        void appStateHandle.remove();
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const updateField = <K extends keyof NotificationSettingsConfig>(
    key: K,
    value: NotificationSettingsConfig[K]
  ) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  const handleSelectCustomAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsUploadingAudio(true);
    try {
      const meta = await soundService.saveCustomNotificationSound(file);
      setCustomSoundMeta(meta);
      setCustomAudioReady(true);
      const nextConfig: NotificationSettingsConfig = {
        ...config,
        soundEnabled: true,
        soundTone: 'custom',
        customSoundName: meta.name,
      };
      setConfig(nextConfig);
      saveNotificationConfig(nextConfig);
      soundService.playByTone('custom', nextConfig.soundVolume);
      toast.success(`Som "${meta.name}" carregado do armazenamento interno!`);
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível carregar este áudio.');
    } finally {
      setIsUploadingAudio(false);
    }
  };

  const handleRemoveCustomAudio = async () => {
    await soundService.clearCustomNotificationSound();
    setCustomSoundMeta(null);
    setCustomAudioReady(false);
    const nextConfig: NotificationSettingsConfig = {
      ...config,
      soundTone: config.soundTone === 'custom' ? 'chime' : config.soundTone,
      customSoundName: undefined,
    };
    setConfig(nextConfig);
    saveNotificationConfig(nextConfig);
    toast.success('Som personalizado removido.');
  };

  const handleRequestPermission = async () => {
    setIsCheckingPerm(true);
    try {
      const status = await requestNotificationPermission();
      const granted = status === 'granted';
      setPermissionGranted(granted);
      if (granted) {
        const nextConfig = { ...config, enabled: true };
        setConfig(nextConfig);
        saveNotificationConfig(nextConfig);
        toast.success('Permissão de notificações liberada no aparelho!');
        await notificationService.scheduleLocalNotification(
          'GODSHOP • Notificações Ativas',
          'Alertas do sistema liberados com sucesso!',
          { category: 'system', route: '/', force: true }
        );
        return;
      }

      if (Capacitor.isNativePlatform()) {
        toast.info('Ative a chave "Permitir notificações" nas configurações do app e retorne.');
        await openNotificationSettings();
      } else if (PlatformBridge.isWindows()) {
        toast.info('Verifique se as notificações estão liberadas no Windows.');
        await openNotificationSettings();
      } else if (embeddedIframe) {
        authorizeInAppNotificationFallback();
        setInAppAuthorized(true);
        const nextConfig = {
          ...config,
          enabled: true,
          floatingPopupEnabled: true,
          dashboardNotificationsEnabled: true,
        };
        setConfig(nextConfig);
        saveNotificationConfig(nextConfig);
        await notificationService.scheduleLocalNotification(
          'GODSHOP • Notificações Ativadas',
          'Alertas na tela, som e Dashboard ativados no preview! Para notificações do Chrome fora da aba, abra no navegador.',
          { category: 'system', route: '/', force: true }
        );
        toast.success('Notificações na tela, som e Dashboard ativadas!');
      } else {
        authorizeInAppNotificationFallback();
        setInAppAuthorized(true);
        toast.info(
          'O navegador está bloqueando notificações externas. Clique no cadeado ao lado da URL e mude Notificações para Permitir.'
        );
      }
    } catch {
      toast.error('Não foi possível solicitar permissão de notificações.');
    } finally {
      setIsCheckingPerm(false);
    }
  };

  const handleTestNotification = async () => {
    setIsTesting(true);
    try {
      // Save current modal draft before testing so tone & lockscreen reflect immediately
      saveNotificationConfig(config);
      await notificationService.ensureAndroidChannels();
      await setupAndroidChannels();

      await notificationService.scheduleLocalNotification(
        'GODSHOP • Teste de Alerta',
        'Notificação ativa no APK, na tela de bloqueio e no painel do sistema!',
        {
          category: 'system',
          route: '/',
          force: true,
        }
      );

      toast.success('Alerta de teste disparado na tela e no aparelho!');
    } catch (e: any) {
      toast.error('Falha ao testar notificação: ' + (e?.message || 'Erro desconhecido'));
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const saved = saveNotificationConfig(config);
      await notificationService.ensureAndroidChannels();
      await setupAndroidChannels();

      if (userId) {
        fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userId,
            settings: {
              notification_config: saved,
              godshop_mobile_notif_enabled: saved.enabled,
              godshop_sound_alerts_enabled: saved.soundEnabled,
              godshop_notif_advance_days: saved.advanceDays,
            },
          }),
        }).catch(() => {});
      }

      toast.success('Configurações de notificação salvas com sucesso!');
      onClose();
    } catch {
      toast.error('Erro ao salvar configurações.');
    } finally {
      setIsSaving(false);
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[9999] bg-black/75 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4 overflow-hidden animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[86dvh] bg-card text-foreground border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-150"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2.5 shrink-0 bg-muted/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center text-emerald-500 shrink-0">
              <BellRing className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold tracking-tight truncate">
                Configurar Notificações
              </h2>
              <p className="text-[11px] text-muted-foreground truncate">
                Celular (APK), tela de bloqueio, sons e Dashboard.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-xl flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer shrink-0"
            aria-label="Fechar modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-3.5 sm:p-4 flex-1 min-h-0 overflow-y-auto overflow-x-hidden space-y-3.5 custom-scrollbar">
          {/* Permission & Platform Status Strip */}
          <div className="p-3 rounded-xl border border-border bg-muted/20 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Smartphone className="h-4 w-4 text-emerald-500 shrink-0" />
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground truncate">
                  {platform === 'android'
                    ? 'Android APK'
                    : platform === 'windows'
                    ? 'Windows (.exe)'
                    : 'Web / PWA'}
                </span>
              </div>
              <span className={cn(
                'text-[11px] font-bold',
                permissionGranted || (embeddedIframe && inAppAuthorized) ? 'text-emerald-500' : 'text-amber-500'
              )}>
                {permissionGranted
                  ? 'Permissão autorizada'
                  : embeddedIframe && inAppAuthorized
                  ? 'Ativo no App (Preview)'
                  : 'Aguardando autorização'}
              </span>
            </div>

            {(!permissionGranted || Capacitor.isNativePlatform() || PlatformBridge.isWindows() || embeddedIframe) && (
              <div className="flex flex-wrap gap-2">
                {!permissionGranted && !(embeddedIframe && inAppAuthorized) && (
                  <button
                    type="button"
                    disabled={isCheckingPerm}
                    onClick={handleRequestPermission}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer flex items-center gap-1.5"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {isCheckingPerm ? 'Solicitando...' : 'Permitir Agora'}
                  </button>
                )}
                {!permissionGranted && embeddedIframe && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold transition flex items-center gap-1.5 text-foreground"
                  >
                    <Smartphone className="h-3.5 w-3.5 text-emerald-500" />
                    Abrir em Aba Própria (Push Chrome)
                  </a>
                )}
                {(Capacitor.isNativePlatform() || PlatformBridge.isWindows()) && (
                  <button
                    type="button"
                    onClick={() => openNotificationSettings()}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold transition cursor-pointer flex items-center gap-1.5"
                  >
                    <Sliders className="h-3.5 w-3.5" />
                    {PlatformBridge.isWindows() ? 'Ajustes Windows' : 'Ajustes Android'}
                  </button>
                )}
                {isAndroidNative && (
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await backgroundService.openAndroidBatterySettings();
                      if (!ok) {
                        toast.info('Abra Configurações > Apps > GODSHOP > Bateria > Sem restrições.');
                      }
                    }}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold transition cursor-pointer flex items-center gap-1.5"
                  >
                    <BatteryCharging className="h-3.5 w-3.5 text-emerald-500" />
                    Bateria 2º Plano
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Master & Screen Toggles */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Exibição no Celular e na Tela
            </h3>

            <ToggleRow
              icon={<Bell className="h-4 w-4 text-emerald-500" />}
              title="Notificações Ativas no APK e Tela"
              description="Envia alertas para a barra de status do celular, Android e Windows (.exe)."
              checked={config.enabled}
              onChange={(v) => updateField('enabled', v)}
            />

            <ToggleRow
              icon={<Lock className="h-4 w-4 text-sky-500" />}
              title="Exibir na Tela de Bloqueio (Android)"
              description="Mostra o conteúdo da notificação na tela bloqueada do celular (visibilidade pública)."
              checked={config.lockscreenVisible}
              onChange={(v) => updateField('lockscreenVisible', v)}
              disabled={!config.enabled}
            />

            <ToggleRow
              icon={<Smartphone className="h-4 w-4 text-amber-500" />}
              title="Banner Flutuante na Tela do App"
              description="Mostra cartão interativo no topo da tela quando chegar novo cadastro ou cobrança."
              checked={config.floatingPopupEnabled}
              onChange={(v) => updateField('floatingPopupEnabled', v)}
            />

            <ToggleRow
              icon={<LayoutDashboard className="h-4 w-4 text-indigo-400" />}
              title="Central de Notificações no Dashboard"
              description="Exibe painel de confirmações pendentes, cadastros e vencimentos na tela inicial."
              checked={config.dashboardNotificationsEnabled}
              onChange={(v) => updateField('dashboardNotificationsEnabled', v)}
            />
          </div>

          {/* Sound Settings */}
          <div className="space-y-3 pt-2 border-t border-border">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Som das Notificações
              </h3>
              <button
                type="button"
                onClick={() => soundService.playByTone(config.soundTone, config.soundVolume)}
                className="text-xs font-bold text-emerald-500 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Volume2 className="h-3.5 w-3.5" />
                Ouvir Toque
              </button>
            </div>

            <ToggleRow
              icon={
                config.soundEnabled ? (
                  <Volume2 className="h-4 w-4 text-emerald-500" />
                ) : (
                  <VolumeX className="h-4 w-4 text-muted-foreground" />
                )
              }
              title="Alertas Sonoros"
              description="Reproduz um som claro no aparelho ao confirmar cadastros, assinaturas ou cobranças."
              checked={config.soundEnabled}
              onChange={(v) => updateField('soundEnabled', v)}
            />

            {config.soundEnabled && (
              <div className="space-y-2.5">
                {/* Volume Boost Control */}
                <div className="p-3 rounded-xl border border-border bg-muted/15 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Volume2 className="h-4 w-4 text-emerald-500 shrink-0" />
                      <span className="text-xs font-bold text-foreground truncate">
                        Volume da Notificação
                      </span>
                      {config.soundVolume > 100 && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 shrink-0">
                          Amplificado
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-black text-emerald-500 tabular-nums shrink-0">
                      {config.soundVolume}%
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const nextVol = Math.max(10, (config.soundVolume || 100) - 10);
                        updateField('soundVolume', nextVol);
                        soundService.playByTone(config.soundTone, nextVol);
                      }}
                      className="h-8 w-8 rounded-lg border border-border bg-background hover:bg-muted flex items-center justify-center cursor-pointer shrink-0"
                      aria-label="Diminuir volume"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>

                    <input
                      type="range"
                      min={10}
                      max={200}
                      step={10}
                      value={config.soundVolume}
                      onChange={(e) => updateField('soundVolume', Number(e.target.value))}
                      onMouseUp={() => soundService.playByTone(config.soundTone, config.soundVolume)}
                      onTouchEnd={() => soundService.playByTone(config.soundTone, config.soundVolume)}
                      className="flex-1 accent-emerald-500 cursor-pointer h-2"
                      aria-label="Volume das notificações"
                    />

                    <button
                      type="button"
                      onClick={() => {
                        const nextVol = Math.min(200, (config.soundVolume || 100) + 10);
                        updateField('soundVolume', nextVol);
                        soundService.playByTone(config.soundTone, nextVol);
                      }}
                      className="h-8 w-8 rounded-lg border border-border bg-background hover:bg-muted flex items-center justify-center cursor-pointer shrink-0"
                      aria-label="Aumentar volume"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {[50, 100, 150, 200].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          updateField('soundVolume', preset);
                          soundService.playByTone(config.soundTone, preset);
                        }}
                        className={cn(
                          'min-h-[30px] px-2 py-1 rounded-lg text-[11px] font-bold border tabular-nums transition cursor-pointer',
                          config.soundVolume === preset
                            ? 'bg-emerald-500 text-black border-emerald-400'
                            : 'bg-background border-border text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {preset}%
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {TONE_OPTIONS.map((tone) => {
                    const active = config.soundTone === tone.id;
                    return (
                      <button
                        key={tone.id}
                        type="button"
                        onClick={() => {
                          updateField('soundTone', tone.id);
                          soundService.playByTone(tone.id, config.soundVolume);
                        }}
                        className={cn(
                          'p-3 rounded-xl border text-left transition cursor-pointer min-h-[56px]',
                          active
                            ? 'border-emerald-500 bg-emerald-500/10'
                            : 'border-border bg-muted/15 hover:bg-muted/30'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold">{tone.label}</span>
                          {active && <Check className="h-3.5 w-3.5 text-emerald-500 shrink-0" />}
                        </div>
                        <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                          {tone.desc}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Custom Sound from Internal Storage */}
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac,.opus,.webm"
                  onChange={handleSelectCustomAudio}
                  className="hidden"
                />
                <div
                  className={cn(
                    'p-3 rounded-xl border transition space-y-2',
                    config.soundTone === 'custom'
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-border bg-muted/15'
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="h-8 w-8 rounded-lg bg-background border border-border flex items-center justify-center shrink-0 mt-0.5">
                        <Music className="h-4 w-4 text-emerald-500" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-foreground">
                            Som Personalizado (Armazenamento Interno)
                          </span>
                          {config.soundTone === 'custom' && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400">
                              Ativo
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground leading-snug mt-0.5 break-all">
                          {customAudioReady && (customSoundMeta?.name || config.customSoundName)
                            ? `Arquivo: ${customSoundMeta?.name || config.customSoundName}`
                            : config.soundTone === 'custom' && !customAudioReady
                            ? 'Áudio não encontrado neste aparelho. Selecione um arquivo abaixo (máx. 5 MB).'
                            : 'Adicione um toque MP3, WAV, OGG ou M4A direto do celular ou computador (máx. 5 MB).'}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={isUploadingAudio}
                      onClick={() => audioInputRef.current?.click()}
                      className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {isUploadingAudio
                        ? 'Carregando...'
                        : customAudioReady
                        ? 'Trocar Áudio'
                        : 'Escolher do Armazenamento'}
                    </button>

                    {customAudioReady && (
                      <>
                        {config.soundTone !== 'custom' && (
                          <button
                            type="button"
                            onClick={() => {
                              updateField('soundTone', 'custom');
                              if (customSoundMeta?.name) {
                                updateField('customSoundName', customSoundMeta.name);
                              }
                              soundService.playByTone('custom', config.soundVolume);
                            }}
                            className="min-h-[34px] px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-bold transition cursor-pointer flex items-center gap-1.5"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Usar Este Som
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => soundService.playByTone('custom', config.soundVolume)}
                          className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-semibold transition cursor-pointer flex items-center gap-1.5"
                        >
                          <Volume2 className="h-3.5 w-3.5 text-emerald-500" />
                          Ouvir
                        </button>
                        <button
                          type="button"
                          onClick={handleRemoveCustomAudio}
                          className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs font-semibold transition cursor-pointer flex items-center gap-1.5"
                          title="Remover áudio personalizado"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remover
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Event Triggers */}
          <div className="space-y-2.5 pt-2 border-t border-border">
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Quais Eventos Notificar
            </h3>

            <ToggleRow
              icon={<Users className="h-4 w-4 text-emerald-500" />}
              title="Confirmação e Novos Cadastros (Clientes / Usuários)"
              description="Dispara confirmação sonora e na tela quando um cliente ou usuário for cadastrado."
              checked={config.notifyNewClients}
              onChange={(v) => updateField('notifyNewClients', v)}
            />

            <ToggleRow
              icon={<Send className="h-4 w-4 text-sky-500" />}
              title="Cadastros Remotos via Link (Tempo Real)"
              description="Alerta imediatamente no APK e Dashboard assim que o cliente enviar o formulário."
              checked={config.notifyRemoteClients}
              onChange={(v) => updateField('notifyRemoteClients', v)}
            />

            <ToggleRow
              icon={<FileCheck className="h-4 w-4 text-emerald-500" />}
              title="Assinaturas Digitais Concluídas"
              description="Dispara som, mensagem na tela e aviso no Dashboard quando o cliente assinar o termo."
              checked={config.notifySignatures}
              onChange={(v) => updateField('notifySignatures', v)}
            />

            <ToggleRow
              icon={<CalendarClock className="h-4 w-4 text-amber-500" />}
              title="Parcelas e Cobranças Pendentes"
              description="Notifica parcelas atrasadas, vencendo hoje ou próximas do vencimento."
              checked={config.notifyBilling}
              onChange={(v) => updateField('notifyBilling', v)}
            />

            {config.notifyBilling && (
              <div className="p-3 rounded-xl border border-border bg-muted/15 space-y-2.5">
                <div>
                  <p className="text-xs font-bold">Antecedência do Aviso de Cobrança</p>
                  <p className="text-[11px] text-muted-foreground">
                    Quantos dias antes do vencimento o sistema começa a alertar.
                  </p>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {ADVANCE_DAY_OPTIONS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => updateField('advanceDays', days)}
                      className={cn(
                        'min-h-[36px] px-2 py-1.5 rounded-lg text-xs font-bold border tabular-nums transition cursor-pointer text-center',
                        config.advanceDays === days
                          ? 'bg-emerald-500 text-black border-emerald-400'
                          : 'bg-background border-border text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {days} {days === 1 ? 'dia' : 'dias'}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-border bg-muted/20 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            disabled={isTesting}
            onClick={handleTestNotification}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <BellRing className="h-3.5 w-3.5 shrink-0" />
            <span>{isTesting ? 'Enviando...' : 'Testar Alerta'}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 sm:flex-none min-h-[40px] px-3.5 py-2 rounded-xl bg-muted hover:bg-muted/80 text-muted-foreground text-xs font-bold transition cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={handleSave}
              className="flex-1 sm:flex-none min-h-[40px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>{isSaving ? 'Salvando...' : 'Salvar'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}

function ToggleRow({
  icon,
  title,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  checked: boolean;
  onChange: (val: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className={cn(
        'p-2.5 sm:p-3 rounded-xl border border-border bg-muted/15 flex items-center justify-between gap-2.5 transition',
        disabled && 'opacity-50 pointer-events-none'
      )}
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <div className="h-8 w-8 rounded-lg bg-background border border-border flex items-center justify-center shrink-0 mt-0.5">
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-foreground break-words">{title}</p>
          <p className="text-[11px] text-muted-foreground leading-snug mt-0.5 break-words">{description}</p>
        </div>
      </div>

      <label className="relative inline-flex items-center cursor-pointer shrink-0">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only peer"
        />
        <div className="w-11 h-6 bg-zinc-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-5 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500" />
      </label>
    </div>
  );
}
