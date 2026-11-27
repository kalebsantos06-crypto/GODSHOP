import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { soundService } from '../utils/sound';
import { PlatformBridge } from '../integrations/platform';
import {
  getNotificationConfig,
  getSafeNotificationId,
  pushInAppNotificationRecord,
} from './notificationPreferences';

export type NotificationCategory = 'billing' | 'client' | 'remote_client' | 'signature' | 'system';

export interface ScheduleNotificationOptions {
  id?: number;
  category?: NotificationCategory;
  route?: string;
  clientName?: string;
  clientPhone?: string;
  amount?: number;
  force?: boolean;
  skipSound?: boolean;
  skipScreenBanner?: boolean;
}

class NotificationService {
  private hasPermission: boolean = false;
  private channelsConfigured: boolean = false;

  public async ensureAndroidChannels(): Promise<void> {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;

    try {
      const config = getNotificationConfig();
      const visibility = config.lockscreenVisible ? 1 : 0;

      await LocalNotifications.createChannel({
        id: 'godshop_billing_channel',
        name: 'Cobranças e Vencimentos',
        description: 'Notificações de parcelas e vencimentos GODSHOP',
        importance: 5,
        visibility,
        sound: config.soundEnabled ? 'default' : undefined,
        vibration: true,
      });

      await LocalNotifications.createChannel({
        id: 'godshop_clients_channel',
        name: 'Cadastros e Clientes',
        description: 'Confirmações de novos clientes, usuários e links remotos GODSHOP',
        importance: 5,
        visibility,
        sound: config.soundEnabled ? 'default' : undefined,
        vibration: true,
      });

      await LocalNotifications.createChannel({
        id: 'godshop_signatures_channel',
        name: 'Assinaturas Concluídas',
        description: 'Alertas imediatos quando clientes assinam termos e notas promissórias GODSHOP',
        importance: 5,
        visibility,
        sound: config.soundEnabled ? 'default' : undefined,
        vibration: true,
      });

      this.channelsConfigured = true;
    } catch (e) {
      console.warn('[NotificationService] Android channel creation warning:', e);
    }
  }

  public async init(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      try {
        const perm = await LocalNotifications.checkPermissions();
        if (perm.display !== 'granted') {
          const req = await LocalNotifications.requestPermissions();
          this.hasPermission = req.display === 'granted';
        } else {
          this.hasPermission = true;
        }

        await this.ensureAndroidChannels();

        // Handle notification tap routing on APK
        LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
          const route = action.notification?.extra?.route;
          if (route && typeof window !== 'undefined') {
            window.location.hash = route.startsWith('#') ? route : `#${route}`;
          }
        }).catch(() => {});
      } catch (e) {
        console.warn('[NotificationService] Native permission check error:', e);
      }
    } else if (PlatformBridge.isWindows()) {
      this.hasPermission = await PlatformBridge.checkWindowsNotificationPermission();
    } else if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'granted') {
        this.hasPermission = true;
      } else if (Notification.permission !== 'denied') {
        Notification.requestPermission()
          .then((permission) => {
            this.hasPermission = permission === 'granted';
          })
          .catch(() => {});
      }
    }
  }

  public async scheduleLocalNotification(
    title: string,
    body: string,
    idOrOptions?: number | ScheduleNotificationOptions,
    maybeOptions?: ScheduleNotificationOptions
  ): Promise<void> {
    const options: ScheduleNotificationOptions =
      typeof idOrOptions === 'object' && idOrOptions !== null
        ? idOrOptions
        : { ...(maybeOptions || {}), id: typeof idOrOptions === 'number' ? idOrOptions : undefined };

    const config = getNotificationConfig();
    const category: NotificationCategory = options.category || 'system';

    if (!options.force) {
      if (!config.enabled) return;
      if (category === 'client' && !config.notifyNewClients) return;
      if (category === 'remote_client' && !config.notifyRemoteClients) return;
      if (category === 'signature' && !config.notifySignatures) return;
      if (category === 'billing' && !config.notifyBilling) return;
    }

    const safeId = getSafeNotificationId(options.id);
    const targetRoute =
      options.route ||
      (category === 'client' || category === 'remote_client'
        ? '/clients'
        : category === 'billing' || category === 'signature'
        ? '/sales'
        : '/');

    // 1. Play configured in-app sound tone with configured volume if enabled
    if (config.soundEnabled && !options.skipSound) {
      soundService.playByTone(config.soundTone, config.soundVolume);
    }

    // 2. Store in Dashboard & App recent notifications feed
    const feedRecord = pushInAppNotificationRecord({
      category,
      title,
      body,
      route: targetRoute,
      clientName: options.clientName,
      clientPhone: options.clientPhone,
      amount: options.amount,
    });

    // 3. Emit in-app phone-style floating screen notification banner
    if ((options.force || config.floatingPopupEnabled) && !options.skipScreenBanner && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('godshop_inapp_notification', {
          detail: feedRecord,
        })
      );
    }

    const channelId =
      category === 'signature'
        ? 'godshop_signatures_channel'
        : category === 'client' || category === 'remote_client'
        ? 'godshop_clients_channel'
        : 'godshop_billing_channel';

    // 4. Native Android/iOS APK status bar & lockscreen notification
    if (Capacitor.isNativePlatform()) {
      try {
        if (!this.channelsConfigured) {
          await this.ensureAndroidChannels();
        }
        const perm = await LocalNotifications.checkPermissions();
        if (perm.display !== 'granted') {
          await LocalNotifications.requestPermissions();
        }

        await LocalNotifications.schedule({
          notifications: [
            {
              title,
              body,
              id: safeId,
              schedule: { at: new Date(Date.now() + 350), allowWhileIdle: true },
              sound: config.soundEnabled ? 'default' : undefined,
              channelId,
              extra: { route: targetRoute, category },
            },
          ],
        });
        return;
      } catch (e) {
        console.warn('[NotificationService] Native schedule error:', e);
      }
    }

    // 5. Desktop Windows (.exe) native notification via Electron
    if (PlatformBridge.isWindows()) {
      const sent = await PlatformBridge.notify(title, body);
      if (sent) return;
    }

    // 6. Web / PWA notification on phone/desktop screen
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg && typeof reg.showNotification === 'function') {
            await reg.showNotification(title, {
              body,
              icon: '/logo.png',
              badge: '/logo.png',
              tag: `godshop-${category}-${safeId}`,
              renotify: true,
              data: { route: targetRoute },
            } as NotificationOptions);
            return;
          }
        }

        new Notification(title, {
          body,
          icon: '/logo.png',
          tag: `godshop-${category}-${safeId}`,
        });
      } catch (e) {}
    }
  }
}

export const notificationService = new NotificationService();
