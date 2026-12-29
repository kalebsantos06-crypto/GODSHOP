import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { getNotificationConfig, getSafeNotificationId } from './notificationPreferences';
import { formatBRL } from '../lib/formatCurrency';

const SENT_PUSH_ALERTS_KEY = 'godshop_sent_push_alerts';

// Serialize native notification operations so cancel + schedule never race
let nativeQueue: Promise<void> = Promise.resolve();

function enqueueNativeOp<T>(fn: () => Promise<T>): Promise<T> {
  const run = nativeQueue.then(fn, fn);
  nativeQueue = run.then(() => undefined, () => undefined);
  return run;
}

export function getBillingNotificationIds(billingKey: string): {
  alertId: number;
  due7amId: number;
  adv7amId: number;
  all: number[];
} {
  const alertId = getSafeNotificationId(billingKey);
  const due7amId = getSafeNotificationId(`${billingKey}_due_7am`);
  const adv7amId = getSafeNotificationId(`${billingKey}_adv_7am`);
  return {
    alertId,
    due7amId,
    adv7amId,
    all: [alertId, due7amId, adv7amId],
  };
}

function isBillingNativeNotification(n: any): boolean {
  if (!n) return false;
  const extra = n.extra || {};
  const data = n.data && typeof n.data === 'object' ? n.data : {};
  if (
    extra.category === 'billing' ||
    typeof extra.billingKey === 'string' ||
    data.category === 'billing' ||
    typeof data.billingKey === 'string'
  ) {
    return true;
  }
  if (n.channelId === 'godshop_billing_channel' || n.channelId === 'godshop_reminders_v1') return true;
  const title = typeof n.title === 'string' ? n.title : '';
  const body = typeof n.body === 'string' ? n.body : '';
  return (
    title.startsWith('GODSHOP:') ||
    title.startsWith('GODSHOP • Vencimento') ||
    title.startsWith('GODSHOP • Lembrete de Cobrança') ||
    (title.toUpperCase().includes('GODSHOP') &&
      (body.toLowerCase().includes('parcela') || body.toLowerCase().includes('vence')))
  );
}

function readSentPushAlerts(): string[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = localStorage.getItem(SENT_PUSH_ALERTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSentPushAlerts(keys: string[]): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(SENT_PUSH_ALERTS_KEY, JSON.stringify(keys));
  } catch {}
}

function formatRecentBillingBody(n: any): string {
  let msg = `A ${n.installmentIndex}ª parcela de ${formatBRL(n.expectedAmount)} do item ${n.itemName} `;
  if (n.daysDiff === 0) msg += 'vence HOJE!';
  else if (n.daysDiff === 1) msg += 'vence AMANHÃ!';
  else if (n.daysDiff === 2) msg += 'vence em 2 dias!';
  else if (n.daysDiff === 3) msg += 'vence em 3 dias!';
  else if (n.daysDiff === -1) msg += 'venceu ONTEM!';
  else if (n.daysDiff === -2) msg += 'venceu há 2 dias!';
  else if (n.daysDiff === -3) msg += 'venceu há 3 dias!';
  else if (n.daysDiff < 0) msg += `venceu há ${Math.abs(n.daysDiff)} dias!`;
  else msg += `vence em ${n.daysDiff} dias!`;
  return msg;
}

async function closeWebBillingNotifications(activeKeys?: Set<string>): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || typeof reg.getNotifications !== 'function') return;
    const shown = await reg.getNotifications();
    for (const notif of shown) {
      const tag = notif.tag || '';
      const key = notif.data?.billingKey || (tag.startsWith('godshop-billing-') ? tag.replace('godshop-billing-', '') : '');
      if (key && (!activeKeys || !activeKeys.has(key))) {
        notif.close();
      }
    }
  } catch {}
}

function doesLegacyNotificationMatchAnyActive(n: any, activeItems: any[]): boolean {
  if (!activeItems || activeItems.length === 0) return false;
  const title = String(n?.title || '').toLowerCase();
  const body = String(n?.body || '').toLowerCase();
  // Advance 7am notifications ("A parcela de <client> ...") have no installment number in the body
  // and always use deterministic adv7amId checked via activeIdSet. Do not let another unpaid installment
  // of the same client keep an already-paid installment's advance warning alive.
  if (body.startsWith('a parcela de ')) return false;
  return activeItems.some((item) => {
    const clientName = String(item?.clientName || '').trim().toLowerCase();
    const instMarker = `${item?.installmentIndex}ª parcela`;
    return clientName && (title.includes(clientName) || body.includes(clientName)) && (!body.includes('parcela') || body.includes(instMarker));
  });
}

async function removeDeliveredSafe(deliveredNotifications: any[], extraIds: number[] = []): Promise<void> {
  const cleanDelivered = (deliveredNotifications || []).filter((n) => n && n.id !== undefined && n.id !== null);
  const idSet = new Set<number>([
    ...cleanDelivered.map((n: any) => Number(n.id)).filter(Number.isFinite),
    ...extraIds.filter(Number.isFinite),
  ]);

  if (cleanDelivered.length > 0) {
    await LocalNotifications.removeDeliveredNotifications({
      notifications: cleanDelivered,
    }).catch(() => {});
  }

  const pluginAny = LocalNotifications as any;
  if (idSet.size > 0 && typeof pluginAny.removeDeliveredNotificationsById === 'function') {
    await pluginAny.removeDeliveredNotificationsById({ ids: Array.from(idSet) }).catch(() => {});
  }
}

async function cancelAndRemoveDeliveredMatching(
  predicate: (n: any) => boolean,
  fallbackIds: number[] = []
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;

  try {
    const pendingRes = await LocalNotifications.getPending().catch(() => ({ notifications: [] }));
    const pendingToCancel = (pendingRes.notifications || []).filter(predicate);
    const pendingIdSet = new Set<number>([
      ...pendingToCancel.map((n: any) => Number(n.id)).filter(Number.isFinite),
      ...fallbackIds.filter(Number.isFinite),
    ]);
    if (pendingIdSet.size > 0) {
      await LocalNotifications.cancel({
        notifications: Array.from(pendingIdSet).map((id) => ({ id })),
      }).catch(() => {});
    }

    const deliveredRes = await LocalNotifications.getDeliveredNotifications().catch(() => ({ notifications: [] }));
    const deliveredToRemove = (deliveredRes.notifications || []).filter(
      (n: any) => predicate(n) || fallbackIds.includes(Number(n.id))
    );
    await removeDeliveredSafe(deliveredToRemove, fallbackIds);
  } catch (err) {
    console.warn('[Notifications] Error cancelling matching native notifications:', err);
  }
}

/**
 * Cancels scheduled future alarms and removes already-delivered Android notifications
 * for a specific paid installment immediately.
 */
export async function cancelBillingNotificationsForInstallment(
  saleId: string,
  installmentIndex: number
): Promise<void> {
  if (!saleId) return;
  const billingKey = `${saleId}_inst_${installmentIndex}`;
  const ids = getBillingNotificationIds(billingKey).all;

  const sent = readSentPushAlerts();
  const filteredSent = sent.filter((k) => k !== billingKey);
  if (filteredSent.length !== sent.length) {
    writeSentPushAlerts(filteredSent);
  }

  await enqueueNativeOp(async () => {
    await cancelAndRemoveDeliveredMatching(
      (n) => {
        const key = n?.extra?.billingKey ?? n?.data?.billingKey;
        return key === billingKey || ids.includes(Number(n?.id));
      },
      ids
    );
  });
}

/**
 * Cancels scheduled future alarms and removes already-delivered Android notifications
 * for all installments of a given sale.
 */
export async function cancelBillingNotificationsForSale(saleId: string, maxInstallments = 36): Promise<void> {
  if (!saleId) return;
  const prefix = `${saleId}_inst_`;
  const saleIdsList: number[] = [];
  for (let idx = 1; idx <= Math.max(12, maxInstallments); idx++) {
    saleIdsList.push(...getBillingNotificationIds(`${prefix}${idx}`).all);
  }

  const sent = readSentPushAlerts();
  const filteredSent = sent.filter((k) => !k.startsWith(prefix));
  if (filteredSent.length !== sent.length) {
    writeSentPushAlerts(filteredSent);
  }

  await enqueueNativeOp(async () => {
    await cancelAndRemoveDeliveredMatching(
      (n) => {
        const sId = n?.extra?.saleId ?? n?.data?.saleId;
        const bKey = String(n?.extra?.billingKey ?? n?.data?.billingKey ?? '');
        return sId === saleId || bKey.startsWith(prefix) || saleIdsList.includes(Number(n?.id));
      },
      saleIdsList
    );
  });
}

/**
 * Cancels scheduled future alarms and removes already-delivered Android notifications
 * for all sales/installments of a deleted client.
 */
export async function cancelBillingNotificationsForClient(
  clientId: string,
  clientName?: string,
  clientSaleIds: string[] = []
): Promise<void> {
  if (!clientId && !clientName && clientSaleIds.length === 0) return;
  const normName = String(clientName || '').trim().toLowerCase();
  const saleIdSet = new Set(clientSaleIds.filter(Boolean));
  const deterministicIds: number[] = [];
  for (const sId of saleIdSet) {
    for (let idx = 1; idx <= 36; idx++) {
      deterministicIds.push(...getBillingNotificationIds(`${sId}_inst_${idx}`).all);
    }
  }

  if (saleIdSet.size > 0) {
    const sent = readSentPushAlerts();
    const filteredSent = sent.filter((k) => {
      const idxPos = k.indexOf('_inst_');
      const sId = idxPos > 0 ? k.slice(0, idxPos) : '';
      return !saleIdSet.has(sId);
    });
    if (filteredSent.length !== sent.length) {
      writeSentPushAlerts(filteredSent);
    }
  }

  await enqueueNativeOp(async () => {
    await cancelAndRemoveDeliveredMatching((n) => {
      if (!isBillingNativeNotification(n) && !deterministicIds.includes(Number(n?.id))) return false;
      const cId = n?.extra?.clientId ?? n?.data?.clientId;
      const sId = n?.extra?.saleId ?? n?.data?.saleId;
      if (clientId && cId === clientId) return true;
      if (sId && saleIdSet.has(sId)) return true;
      if (deterministicIds.includes(Number(n?.id))) return true;
      if (normName && (String(n?.title || '').toLowerCase().includes(normName) || String(n?.body || '').toLowerCase().includes(normName))) {
        return true;
      }
      return false;
    }, deterministicIds);
  });
}

/**
 * Reconciles all pending 7AM alarms, delivered Android status bar notifications,
 * and immediate due alerts against the current active unpaid installments.
 * Always executes cleanly even when allActiveItems is empty so zero stale alarms remain.
 */
export async function reconcileBillingNotifications(
  allActiveItems: any[],
  recentAlertItems: any[] = []
): Promise<void> {
  const safeAll = Array.isArray(allActiveItems) ? allActiveItems : [];
  const safeRecent = Array.isArray(recentAlertItems) ? recentAlertItems : [];
  const activeKeys = new Set<string>(safeAll.map((item) => String(item.id)));
  const activeIdSet = new Set<number>();
  for (const item of safeAll) {
    if (!item?.id) continue;
    for (const id of getBillingNotificationIds(String(item.id)).all) {
      activeIdSet.add(id);
    }
  }

  // Prune paid/deleted keys from sent push history so status remains synchronized
  const prevSent = readSentPushAlerts();
  const prunedSent = prevSent.filter((key) => activeKeys.has(key));
  if (prunedSent.length !== prevSent.length) {
    writeSentPushAlerts(prunedSent);
  }

  await closeWebBillingNotifications(activeKeys);

  if (!Capacitor.isNativePlatform()) return;

  const config = getNotificationConfig();

  await enqueueNativeOp(async () => {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') return;

      // 1. Cancel ALL pending billing notifications (rescheduled deterministically below)
      const pending = await LocalNotifications.getPending().catch(() => ({ notifications: [] }));
      const pendingBilling = (pending.notifications || []).filter(isBillingNativeNotification);
      if (pendingBilling.length > 0) {
        await LocalNotifications.cancel({
          notifications: pendingBilling.map((n: any) => ({ id: n.id })),
        }).catch(() => {});
      }

      // 2. Remove DELIVERED billing notifications on Android shade whose installment was paid or client deleted
      const delivered = await LocalNotifications.getDeliveredNotifications().catch(() => ({ notifications: [] }));
      const deliveredBilling = (delivered.notifications || []).filter(isBillingNativeNotification);
      const staleDelivered = deliveredBilling.filter((n: any) => {
        if (!config.enabled || !config.notifyBilling || safeAll.length === 0) return true;
        const billingKey = n?.extra?.billingKey ?? n?.data?.billingKey;
        if (typeof billingKey === 'string' && billingKey.length > 0) {
          return !activeKeys.has(billingKey);
        }
        const nid = Number(n?.id);
        if (Number.isFinite(nid) && activeIdSet.has(nid)) {
          return false;
        }
        return !doesLegacyNotificationMatchAnyActive(n, safeAll);
      });

      if (staleDelivered.length > 0) {
        await removeDeliveredSafe(staleDelivered);
      }

      if (!config.enabled || !config.notifyBilling || safeAll.length === 0) {
        return;
      }

      const notificationsToSchedule: any[] = [];
      const now = Date.now();
      const advanceDays = Math.max(1, config.advanceDays || 2);

      // 3. Dispatch immediate deterministic notifications for newly-entered recent alerts
      const currentSent = new Set(readSentPushAlerts());
      let sentUpdated = false;
      for (const item of safeRecent) {
        if (!item?.id || currentSent.has(item.id)) continue;
        const ids = getBillingNotificationIds(item.id);
        const clientId = item.clientData?.id || item.saleData?.client_id || '';
        notificationsToSchedule.push({
          id: ids.alertId,
          title: `GODSHOP: ${item.clientName}`,
          body: formatRecentBillingBody(item),
          channelId: 'godshop_billing_channel',
          sound: config.soundEnabled ? 'default' : undefined,
          schedule: { at: new Date(now + 350), allowWhileIdle: true },
          extra: {
            route: '/sales',
            category: 'billing',
            kind: 'billing_alert',
            billingKey: item.id,
            saleId: item.saleId,
            clientId,
          },
        });
        currentSent.add(item.id);
        sentUpdated = true;
      }
      if (sentUpdated) {
        writeSentPushAlerts(Array.from(currentSent));
      }

      // 4. Schedule future 7:00 AM due-date & advance-warning alarms for unpaid installments
      const futureScheduleList: any[] = [];
      for (const item of safeAll) {
        if (!item?.id) continue;
        const ids = getBillingNotificationIds(item.id);
        const clientId = item.clientData?.id || item.saleData?.client_id || '';
        const dueDate = new Date(item.dueDate);
        const expectedAmountStr = formatBRL(item.expectedAmount);

        const scheduleDate = new Date(dueDate);
        scheduleDate.setHours(7, 0, 0, 0);

        if (scheduleDate.getTime() > now) {
          futureScheduleList.push({
            id: ids.due7amId,
            title: `GODSHOP • Vencimento Hoje: ${item.clientName}`,
            body: `A ${item.installmentIndex}ª parcela de ${expectedAmountStr} (${item.itemName}) vence hoje às 7h!`,
            channelId: 'godshop_billing_channel',
            sound: config.soundEnabled ? 'default' : undefined,
            schedule: { at: scheduleDate, allowWhileIdle: true },
            extra: {
              route: '/sales',
              category: 'billing',
              kind: 'billing_due_7am',
              billingKey: item.id,
              saleId: item.saleId,
              clientId,
            },
          });
        }

        const warningDate = new Date(dueDate);
        warningDate.setDate(warningDate.getDate() - advanceDays);
        warningDate.setHours(7, 0, 0, 0);

        if (warningDate.getTime() > now) {
          futureScheduleList.push({
            id: ids.adv7amId,
            title: `GODSHOP • Lembrete de Cobrança (${advanceDays}d)`,
            body: `A parcela de ${item.clientName} (${item.itemName}) no valor de ${expectedAmountStr} vence em ${advanceDays} dias.`,
            channelId: 'godshop_billing_channel',
            sound: config.soundEnabled ? 'default' : undefined,
            schedule: { at: warningDate, allowWhileIdle: true },
            extra: {
              route: '/sales',
              category: 'billing',
              kind: 'billing_adv_7am',
              billingKey: item.id,
              saleId: item.saleId,
              clientId,
            },
          });
        }
      }

      const finalBatch = [...notificationsToSchedule, ...futureScheduleList.slice(0, 60)];
      if (finalBatch.length > 0) {
        await LocalNotifications.schedule({
          notifications: finalBatch,
        });
      }
    } catch (error) {
      console.error('[Notifications] Error reconciling native billing notifications:', error);
    }
  });
}

export async function scheduleDailyBillingNotificationsAt7AM(items: any[]): Promise<void> {
  await reconcileBillingNotifications(items, []);
}
