export type NotificationTone = 'chime' | 'bell' | 'alert' | 'custom';

export interface NotificationSettingsConfig {
  enabled: boolean;
  soundEnabled: boolean;
  soundTone: NotificationTone;
  soundVolume: number;
  customSoundName?: string;
  notifyNewClients: boolean;
  notifyRemoteClients: boolean;
  notifySignatures: boolean;
  notifyBilling: boolean;
  advanceDays: number;
  lockscreenVisible: boolean;
  floatingPopupEnabled: boolean;
  dashboardNotificationsEnabled: boolean;
}

export interface InAppNotificationRecord {
  id: string;
  category: 'client' | 'remote_client' | 'signature' | 'billing' | 'system';
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  route?: string;
  clientName?: string;
  clientPhone?: string;
  amount?: number;
}

const CONFIG_STORAGE_KEY = 'godshop_notification_config';
const LEGACY_MOBILE_NOTIF_KEY = 'godshop_mobile_notif_enabled';
const LEGACY_SOUND_ALERTS_KEY = 'godshop_sound_alerts_enabled';
const ADVANCE_DAYS_KEY = 'godshop_notif_advance_days';
const IN_APP_FEED_KEY = 'godshop_recent_notifications_feed';

export const DEFAULT_NOTIFICATION_CONFIG: NotificationSettingsConfig = {
  enabled: true,
  soundEnabled: true,
  soundTone: 'chime',
  soundVolume: 120,
  notifyNewClients: true,
  notifyRemoteClients: true,
  notifySignatures: true,
  notifyBilling: true,
  advanceDays: 2,
  lockscreenVisible: true,
  floatingPopupEnabled: true,
  dashboardNotificationsEnabled: true,
};

export function getNotificationConfig(): NotificationSettingsConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_NOTIFICATION_CONFIG };
  }

  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};

    const legacyMobile = localStorage.getItem(LEGACY_MOBILE_NOTIF_KEY);
    const legacySound = localStorage.getItem(LEGACY_SOUND_ALERTS_KEY);
    const legacyDays = localStorage.getItem(ADVANCE_DAYS_KEY);

    const enabled =
      typeof parsed.enabled === 'boolean'
        ? parsed.enabled
        : legacyMobile !== 'false';

    const soundEnabled =
      typeof parsed.soundEnabled === 'boolean'
        ? parsed.soundEnabled
        : legacySound !== 'false';

    const parsedDays = Number(parsed.advanceDays ?? legacyDays ?? DEFAULT_NOTIFICATION_CONFIG.advanceDays);
    const advanceDays = Number.isFinite(parsedDays) && parsedDays >= 0 && parsedDays <= 30
      ? Math.round(parsedDays)
      : DEFAULT_NOTIFICATION_CONFIG.advanceDays;

    const parsedVol = Number(parsed.soundVolume ?? DEFAULT_NOTIFICATION_CONFIG.soundVolume);
    const soundVolume = Number.isFinite(parsedVol) && parsedVol >= 10 && parsedVol <= 200
      ? Math.round(parsedVol)
      : DEFAULT_NOTIFICATION_CONFIG.soundVolume;

    const soundTone: NotificationTone =
      parsed.soundTone === 'bell' ||
      parsed.soundTone === 'alert' ||
      parsed.soundTone === 'chime' ||
      parsed.soundTone === 'custom'
        ? parsed.soundTone
        : 'chime';

    const customSoundName =
      typeof parsed.customSoundName === 'string' && parsed.customSoundName.trim()
        ? parsed.customSoundName.trim()
        : undefined;

    return {
      enabled,
      soundEnabled,
      soundTone,
      soundVolume,
      customSoundName,
      notifyNewClients: typeof parsed.notifyNewClients === 'boolean' ? parsed.notifyNewClients : true,
      notifyRemoteClients: typeof parsed.notifyRemoteClients === 'boolean' ? parsed.notifyRemoteClients : true,
      notifySignatures: typeof parsed.notifySignatures === 'boolean' ? parsed.notifySignatures : true,
      notifyBilling: typeof parsed.notifyBilling === 'boolean' ? parsed.notifyBilling : true,
      advanceDays,
      lockscreenVisible: typeof parsed.lockscreenVisible === 'boolean' ? parsed.lockscreenVisible : true,
      floatingPopupEnabled: typeof parsed.floatingPopupEnabled === 'boolean' ? parsed.floatingPopupEnabled : true,
      dashboardNotificationsEnabled: typeof parsed.dashboardNotificationsEnabled === 'boolean' ? parsed.dashboardNotificationsEnabled : true,
    };
  } catch {
    return { ...DEFAULT_NOTIFICATION_CONFIG };
  }
}

export function saveNotificationConfig(
  patch: Partial<NotificationSettingsConfig>
): NotificationSettingsConfig {
  const current = getNotificationConfig();
  const next: NotificationSettingsConfig = {
    ...current,
    ...patch,
    soundVolume:
      patch.soundVolume !== undefined
        ? Math.max(10, Math.min(200, Math.round(Number(patch.soundVolume) || 100)))
        : current.soundVolume,
    advanceDays:
      patch.advanceDays !== undefined
        ? Math.max(0, Math.min(30, Math.round(Number(patch.advanceDays) || 0)))
        : current.advanceDays,
  };

  try {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(next));
    localStorage.setItem(LEGACY_MOBILE_NOTIF_KEY, String(next.enabled));
    localStorage.setItem(LEGACY_SOUND_ALERTS_KEY, String(next.soundEnabled));
    localStorage.setItem(ADVANCE_DAYS_KEY, String(next.advanceDays));
  } catch (e) {
    console.warn('[NotificationPreferences] Could not save config:', e);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('notification_settings_updated', { detail: next }));
  }

  return next;
}

/**
 * Normalizes any numeric ID to a safe strictly positive 32-bit integer
 * required by Android/Capacitor LocalNotifications (1 .. 2,147,483,646).
 */
export function getSafeNotificationId(rawId?: number | string): number {
  if (typeof rawId === 'number' && Number.isFinite(rawId) && rawId > 0) {
    const mod = Math.floor(rawId) % 2147483640;
    return mod > 0 ? mod : 1;
  }
  if (typeof rawId === 'string' && rawId.trim().length > 0) {
    let hash = 0;
    for (let i = 0; i < rawId.length; i++) {
      hash = ((hash * 31 + rawId.charCodeAt(i)) & 0x7fffffff);
    }
    return hash > 0 ? hash : 1;
  }
  return Math.floor((Date.now() % 2000000000) + Math.floor(Math.random() * 100000) + 1);
}

export function getInAppNotificationFeed(): InAppNotificationRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(IN_APP_FEED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function pushInAppNotificationRecord(
  record: Omit<InAppNotificationRecord, 'id' | 'createdAt' | 'read'> & { id?: string; createdAt?: string; read?: boolean }
): InAppNotificationRecord {
  const fullRecord: InAppNotificationRecord = {
    id: record.id || `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    category: record.category,
    title: record.title,
    body: record.body,
    createdAt: record.createdAt || new Date().toISOString(),
    read: record.read ?? false,
    route: record.route,
    clientName: record.clientName,
    clientPhone: record.clientPhone,
    amount: record.amount,
  };

  if (typeof window !== 'undefined') {
    try {
      const existing = getInAppNotificationFeed();
      const deduped = existing.filter((item) => item.id !== fullRecord.id);
      const updated = [fullRecord, ...deduped].slice(0, 40);
      localStorage.setItem(IN_APP_FEED_KEY, JSON.stringify(updated));
      window.dispatchEvent(new CustomEvent('godshop_notifications_feed_updated', { detail: updated }));
    } catch (e) {
      console.warn('[NotificationPreferences] Could not save feed item:', e);
    }
  }

  return fullRecord;
}

export function markInAppNotificationRead(id: string): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getInAppNotificationFeed();
    const updated = existing.map((item) => (item.id === id ? { ...item, read: true } : item));
    localStorage.setItem(IN_APP_FEED_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('godshop_notifications_feed_updated', { detail: updated }));
  } catch {}
}

export function markAllInAppNotificationsRead(): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getInAppNotificationFeed();
    const updated = existing.map((item) => ({ ...item, read: true }));
    localStorage.setItem(IN_APP_FEED_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('godshop_notifications_feed_updated', { detail: updated }));
  } catch {}
}

export function clearInAppNotificationFeed(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(IN_APP_FEED_KEY, '[]');
    window.dispatchEvent(new CustomEvent('godshop_notifications_feed_updated', { detail: [] }));
  } catch {}
}
