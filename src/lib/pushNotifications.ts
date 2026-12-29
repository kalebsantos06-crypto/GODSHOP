import { Capacitor } from '@capacitor/core';
import { LocalNotifications, Channel } from '@capacitor/local-notifications';
import { NativeSettings, AndroidSettings, IOSSettings } from 'capacitor-native-settings';
import { getNotificationConfig, getSafeNotificationId } from '../services/notificationPreferences';
import { PlatformBridge } from '../integrations/platform';
import { scheduleDailyBillingNotificationsAt7AM } from '../services/notifications';

const CHANNEL_ID = 'godshop_reminders_v1';
const CLIENTS_CHANNEL_ID = 'godshop_clients_channel';

const INAPP_FALLBACK_KEY = 'godshop_web_inapp_authorized';

export function isEmbeddedIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function hasInAppNotificationFallback(): boolean {
  try {
    return typeof window !== 'undefined' && localStorage.getItem(INAPP_FALLBACK_KEY) === 'true';
  } catch {
    return false;
  }
}

export function authorizeInAppNotificationFallback(): void {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(INAPP_FALLBACK_KEY, 'true');
    }
  } catch {}
}

export async function checkNotificationPermission(): Promise<boolean> {
  if (PlatformBridge.isWindows()) {
    return await PlatformBridge.checkWindowsNotificationPermission();
  }

  if (!Capacitor.isNativePlatform()) {
    return typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
  }

  try {
    const permStatus = await LocalNotifications.checkPermissions();
    if (permStatus.display === 'granted') {
      await setupAndroidChannels();
      return true;
    }
    return false;
  } catch (error) {
    console.error('Error checking notification permission:', error);
    return false;
  }
}

export async function requestNotificationPermission(): Promise<'granted' | 'denied' | 'prompt'> {
  if (PlatformBridge.isWindows()) {
    return await PlatformBridge.requestWindowsNotificationPermission();
  }

  if (!Capacitor.isNativePlatform()) {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'denied';
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    try {
      const permission = await Notification.requestPermission();
      return permission === 'granted' ? 'granted' : 'denied';
    } catch {
      return 'denied';
    }
  }

  try {
    let permStatus = await LocalNotifications.checkPermissions();
    if (permStatus.display === 'granted') {
      await setupAndroidChannels();
      return 'granted';
    }

    permStatus = await LocalNotifications.requestPermissions();
    if (permStatus.display === 'granted') {
      await setupAndroidChannels();
      return 'granted';
    }

    return 'denied';
  } catch (error) {
    console.error('Error requesting native notification permission:', error);
    return 'denied';
  }
}

export async function setupAndroidChannels() {
  if (Capacitor.getPlatform() !== 'android') return;

  try {
    const config = getNotificationConfig();
    const visibility = config.lockscreenVisible ? 1 : 0;

    const remindersChannel: Channel = {
      id: CHANNEL_ID,
      name: 'Lembretes de Faturas',
      description: 'Notificações para parcelas e faturas vencidas/a vencer',
      importance: 5,
      visibility,
      vibration: true,
      sound: config.soundEnabled ? 'default' : undefined,
    };

    const clientsChannel: Channel = {
      id: CLIENTS_CHANNEL_ID,
      name: 'Cadastros e Clientes',
      description: 'Notificações de confirmação de cadastro e solicitações remotas',
      importance: 5,
      visibility,
      vibration: true,
      sound: config.soundEnabled ? 'default' : undefined,
    };

    await LocalNotifications.createChannel(remindersChannel);
    await LocalNotifications.createChannel(clientsChannel);
  } catch (error) {
    console.error('Error creating Android notification channel:', error);
  }
}

export async function openNotificationSettings(): Promise<boolean> {
  if (PlatformBridge.isWindows()) {
    return await PlatformBridge.openWindowsNotificationSettings();
  }

  if (!Capacitor.isNativePlatform()) return false;

  try {
    if (Capacitor.getPlatform() === 'android') {
      try {
        await NativeSettings.openAndroid({
          option: AndroidSettings.AppNotification,
        });
        return true;
      } catch {
        await NativeSettings.openAndroid({
          option: AndroidSettings.ApplicationDetails,
        });
        return true;
      }
    } else if (Capacitor.getPlatform() === 'ios') {
      await NativeSettings.openIOS({
        option: IOSSettings.App,
      });
      return true;
    }
    return false;
  } catch (error) {
    console.error('Error opening app settings:', error);
    return false;
  }
}

interface NotificationPayload {
  id: number;
  title: string;
  body: string;
  channelId?: string;
  extra?: Record<string, any> | null;
}

export async function showNotification(payload: NotificationPayload) {
  const config = getNotificationConfig();
  if (!config.enabled) return;

  const isGranted = await checkNotificationPermission();
  if (!isGranted) return;

  const safeId = getSafeNotificationId(payload.id);

  if (Capacitor.isNativePlatform()) {
    try {
      await LocalNotifications.schedule({
        notifications: [
          {
            id: safeId,
            title: payload.title,
            body: payload.body,
            channelId: payload.channelId || CHANNEL_ID,
            schedule: { at: new Date(Date.now() + 300), allowWhileIdle: true },
            sound: config.soundEnabled ? 'default' : undefined,
            actionTypeId: '',
            extra: payload.extra || null,
          },
        ],
      });
    } catch (error) {
      console.error('Error scheduling native notification:', error);
    }
  } else {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification(payload.title, {
            body: payload.body,
            icon: '/logo.png',
            tag: payload.extra?.billingKey ? `godshop-billing-${payload.extra.billingKey}` : String(safeId),
            data: payload.extra || undefined,
            requireInteraction: true,
          });
          return;
        }
      }

      new Notification(payload.title, {
        body: payload.body,
        icon: '/logo.png',
        tag: payload.extra?.billingKey ? `godshop-billing-${payload.extra.billingKey}` : String(safeId),
        requireInteraction: true,
      });
    } catch (error) {
      console.error('Error triggering web notification:', error);
    }
  }
}

export async function scheduleBackgroundNotifications(items: any[]) {
  return await scheduleDailyBillingNotificationsAt7AM(items);
}
