import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { getNotificationConfig, getSafeNotificationId } from './notificationPreferences';
import { formatBRL } from '../lib/formatCurrency';

export async function scheduleDailyBillingNotificationsAt7AM(items: any[]): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;

  const config = getNotificationConfig();
  if (!config.enabled || !config.notifyBilling) return;

  try {
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') {
      const req = await LocalNotifications.requestPermissions();
      if (req.display !== 'granted') return;
    }

    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length > 0) {
      await LocalNotifications.cancel(pending);
    }

    const notificationsToSchedule: any[] = [];
    const now = new Date();
    const advanceDays = Math.max(1, config.advanceDays || 2);

    for (const item of items) {
      const numericId = getSafeNotificationId(item.id);
      const dueDate = new Date(item.dueDate);
      const expectedAmountStr = formatBRL(item.expectedAmount);

      // Schedule for 7:00 AM on the due date
      const scheduleDate = new Date(dueDate);
      scheduleDate.setHours(7, 0, 0, 0);

      if (scheduleDate.getTime() > now.getTime()) {
        notificationsToSchedule.push({
          id: numericId,
          title: `GODSHOP • Vencimento Hoje: ${item.clientName}`,
          body: `A ${item.installmentIndex}ª parcela de ${expectedAmountStr} (${item.itemName}) vence hoje às 7h!`,
          channelId: 'godshop_billing_channel',
          sound: config.soundEnabled ? 'default' : undefined,
          schedule: { at: scheduleDate, allowWhileIdle: true },
          extra: { route: '/sales' },
        });
      }

      // Schedule advance warning at 7:00 AM
      const warningDate = new Date(dueDate);
      warningDate.setDate(warningDate.getDate() - advanceDays);
      warningDate.setHours(7, 0, 0, 0);

      if (warningDate.getTime() > now.getTime()) {
        notificationsToSchedule.push({
          id: getSafeNotificationId(numericId + 1000000),
          title: `GODSHOP • Lembrete de Cobrança (${advanceDays}d)`,
          body: `A parcela de ${item.clientName} (${item.itemName}) no valor de ${expectedAmountStr} vence em ${advanceDays} dias.`,
          channelId: 'godshop_billing_channel',
          sound: config.soundEnabled ? 'default' : undefined,
          schedule: { at: warningDate, allowWhileIdle: true },
          extra: { route: '/sales' },
        });
      }
    }

    if (notificationsToSchedule.length > 0) {
      await LocalNotifications.schedule({
        notifications: notificationsToSchedule.slice(0, 60),
      });
    }
  } catch (error) {
    console.error('[Notifications] Error scheduling 7 AM daily billing notifications:', error);
  }
}
