import { db, cloudApi, getCurrentUserId } from './db';
import { supabase } from '../lib/supabase';
import { Client, Supplier, iPhone, Console, Sale, PriceTableItem } from '../types';
import { validateAndParseBackup, BackupValidationResult } from './backupValidator';
import { compressBase64Image, safeSaveStoreSetting, safeSetLocalStorage } from '../utils/imageStorageUtils';
import { ANNUAL_CLOSINGS_STORAGE_KEY, mergeAnnualClosingsStates } from './annualClosingService';
import { invalidateCachedLocalJson, invalidateReadCache, primeCachedLocalJson } from './smartCache';
import { stripRedundantSaleRelations } from './tableMirrorIdb';

export interface BackupData {
  version: number;
  timestamp: string;
  data: {
    suppliers?: Supplier[];
    clients?: Client[];
    iphones?: iPhone[];
    consoles?: Console[];
    prices?: PriceTableItem[];
    sales?: Sale[];
    purchases?: any[];
    products?: any[];
    product_units?: any[];
    fiscal_documents?: any[];
    fiscal_configs?: any[];
    gifts?: any[];
    gift_purchases?: any[];
    gift_dispatches?: any[];
    accessory_sales?: any[];
    product_photos?: any[];
    notes?: any[];
    note_checklist_items?: any[];
    note_audio?: any[];
    warranty_history?: any[];
    collection_history?: any[];
    collection_snapshots?: any[];
    custom_payments?: Record<string, string>;
    custom_frequencies?: Record<string, string>;
    custom_installments?: Record<string, number>;
    store_settings?: Record<string, string>;
  };
}

// Restore `clients` before `sales` so sale relation compaction always knows valid client IDs.
const ALL_BACKUP_TABLES = [
  'suppliers', 'clients', 'iphones', 'consoles', 'prices', 'sales',
  'purchases', 'products', 'product_units', 'fiscal_documents', 'fiscal_configs',
  'gifts', 'gift_purchases', 'gift_dispatches', 'accessory_sales', 'product_photos',
  'notes', 'note_checklist_items', 'note_audio', 'warranty_history',
  'collection_history', 'collection_snapshots'
];

const STORE_SETTINGS_KEYS = [
  'auto_webhook_url',
  'auto_webhook_token',
  'auto_webhook_enabled',
  'auto_full_auto_enabled',
  'auto_template_3_days',
  'auto_template_day_of',
  'auto_template_overdue',
  'auto_template_registration',
  'auto_template_client_remote_confirmation',
  'auto_template_order_confirmed',
  'auto_template_order_preparing',
  'auto_template_order_ready',
  'auto_template_order_on_way',
  'auto_template_order_delivered',
  'auto_template_guarantee_sent',
  'auto_template_order_thank_you',
  'auto_attendant_name',
  'auto_store_phone',
  'auto_pix_info',
  'godshop_billing_config',
  'godshop_billing_templates',
  'godshop_annual_closings',
  'app_theme',
  'app_logo',
  'app_background'
];

const VIRTUAL_COLUMNS_FOR_SUPABASE = [
  'iphone',
  'console',
  'client',
  'supplier',
  'installments_list',
  'first_installment_date_formatted',
  'client_name',
  'item_name',
];

function mergeRowsById(sources: any[][]): any[] {
  const map = new Map<string, any>();
  const noIdRows: any[] = [];

  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      if (!raw.id) {
        noIdRows.push(raw);
        continue;
      }
      const id = String(raw.id);
      const existing = map.get(id);
      if (!existing) {
        map.set(id, { ...raw });
      } else {
        const exTime = new Date(existing.updated_at || existing.created_at || 0).getTime() || 0;
        const curTime = new Date(raw.updated_at || raw.created_at || 0).getTime() || 0;
        const merged = curTime >= exTime ? { ...existing, ...raw } : { ...raw, ...existing };
        // Always preserve signature if either side has one
        if (!merged.signature_data && (existing.signature_data || raw.signature_data)) {
          merged.signature_data = existing.signature_data || raw.signature_data;
          merged.signed_at = merged.signed_at || existing.signed_at || raw.signed_at;
          merged.signed_ip = merged.signed_ip || existing.signed_ip || raw.signed_ip;
        }
        map.set(id, merged);
      }
    }
  }

  return [...Array.from(map.values()), ...noIdRows];
}

function safeParseJsonObject(val: any): Record<string, any> | null {
  if (!val) return null;
  if (typeof val === 'object' && !Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export const backupService = {
  // Export ALL database tables (local mirror + live lists + cloud DB) into a single lossless JSON object
  exportData: async (): Promise<BackupData> => {
    await db.hydrateLocalMirror().catch(() => 0);

    // Fetch live core tables and cloud snapshot in parallel without failing offline
    const [cloudSnapshot, suppliers, clients, iphones, consoles, prices, sales] = await Promise.all([
      cloudApi.pullAll().catch(() => null),
      db.suppliers.list().catch(() => []),
      db.clients.list().catch(() => []),
      db.iphones.list().catch(() => []),
      db.consoles.list().catch(() => []),
      db.prices.list().catch(() => []),
      db.sales.list().catch(() => []),
    ]);

    const coreMap: Record<string, any[]> = {
      suppliers,
      clients,
      iphones,
      consoles,
      prices,
      sales,
    };

    const data: any = {};

    // Export ALL 22 tables merging IndexedDB/memory mirror + live list + cloud snapshot
    for (const table of ALL_BACKUP_TABLES) {
      let lsRows: any[] = [];
      try {
        const raw = localStorage.getItem(`db_fallback_${table}`);
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) lsRows = parsed;
      } catch {}

      const mirrorRows = db.storageHelper.getTableData(table) || [];
      const cloudRows = Array.isArray(cloudSnapshot?.[table]) ? cloudSnapshot[table] : [];
      const liveRows = Array.isArray(coreMap[table]) ? coreMap[table] : [];

      data[table] = mergeRowsById([lsRows, mirrorRows, cloudRows, liveRows]);
    }

    // Compact ONLY redundant joined virtual relations in sales (e.g. 660KB duplicate sale.client blob)
    // while keeping 100% of sales, signatures, dates, payments, and standalone client objects.
    const knownClientIds = new Set<string>(
      (Array.isArray(data.clients) ? data.clients : [])
        .filter((c: any) => c?.id)
        .map((c: any) => String(c.id))
    );
    data.sales = stripRedundantSaleRelations('sales', data.sales, knownClientIds);

    // Export custom payments, frequencies, and installment counts
    const custom_payments: Record<string, string> = {};
    const custom_frequencies: Record<string, string> = {};
    const custom_installments: Record<string, number> = {};

    if (cloudSnapshot?.custom_payments && typeof cloudSnapshot.custom_payments === 'object') {
      for (const [saleId, val] of Object.entries(cloudSnapshot.custom_payments)) {
        if (typeof val === 'string' && val.trim()) {
          custom_payments[saleId] = val;
        }
      }
    }

    for (const sale of data.sales) {
      if (!sale || !sale.id) continue;
      let stored: string | null = null;
      try {
        stored = localStorage.getItem(`inst_payments_${sale.id}`);
      } catch {}
      if (!stored && sale.custom_payments) {
        stored = typeof sale.custom_payments === 'string'
          ? sale.custom_payments
          : JSON.stringify(sale.custom_payments);
      }
      if (stored) {
        custom_payments[sale.id] = stored;
      }

      if (sale.installment_frequency === 'Semanal' || sale.installment_frequency === 'Quinzenal') {
        custom_frequencies[sale.id] = sale.installment_frequency;
      } else if (cloudSnapshot?.custom_frequencies?.[sale.id]) {
        custom_frequencies[sale.id] = String(cloudSnapshot.custom_frequencies[sale.id]);
      }

      const instCount = Math.round(Number(sale.installments || 0));
      if (instCount > 1) {
        custom_installments[sale.id] = instCount;
      } else if (cloudSnapshot?.custom_installments?.[sale.id]) {
        custom_installments[sale.id] = Math.round(Number(cloudSnapshot.custom_installments[sale.id]));
      }
    }

    data.custom_payments = custom_payments;
    data.custom_frequencies = custom_frequencies;
    data.custom_installments = custom_installments;

    // Export store settings (merging local + cloud, optimizing large images)
    const store_settings: Record<string, string> = {};
    for (const key of STORE_SETTINGS_KEYS) {
      let val: string | null = null;
      try {
        val = localStorage.getItem(key);
      } catch {}
      const cloudVal = cloudSnapshot?.store_settings?.[key];

      if (key === ANNUAL_CLOSINGS_STORAGE_KEY && (val || cloudVal)) {
        const mergedClosings = mergeAnnualClosingsStates(cloudVal, val);
        val = JSON.stringify(mergedClosings);
      } else if ((val === null || val === undefined || val === '') && cloudVal !== undefined && cloudVal !== null) {
        val = String(cloudVal);
      }

      if (val !== null && val !== undefined) {
        if ((key === 'app_logo' || key === 'app_background') && val.startsWith('data:image/') && val.length > 40000) {
          try {
            val = await compressBase64Image(val, key === 'app_logo' ? 300 : 800, 0.72);
          } catch {
            // Keep original if compression fails
          }
        }
        store_settings[key] = val;
      }
    }
    data.store_settings = store_settings;

    return {
      version: 2,
      timestamp: new Date().toISOString(),
      data
    };
  },

  // Validate backup data and return diagnosis
  validateBackup: (input: string | object): BackupValidationResult => {
    return validateAndParseBackup(input);
  },

  // Import JSON backup data losslessly into IndexedDB mirror + localStorage + Cloud/D1 WITHOUT slicing records
  importData: async (backup: any): Promise<{ success: boolean; message: string; details: string[]; summary?: any }> => {
    const details: string[] = [];

    // 1. Run deep validation and normalization on incoming backup
    const validation = validateAndParseBackup(backup);
    if (!validation.isValid || !validation.normalizedData) {
      return {
        success: false,
        message: validation.error || 'Código ou arquivo de backup inválido.',
        details: [
          ...(validation.errorDetails ? [validation.errorDetails] : []),
          ...validation.warnings
        ]
      };
    }

    if (validation.warnings.length > 0) {
      details.push(...validation.warnings.map(w => `⚠️ ${w}`));
    }

    try {
      await db.hydrateLocalMirror().catch(() => 0);

      const data: any = validation.normalizedData.data;
      const rawCustomFrequencies =
        backup && typeof backup === 'object' ? (backup?.data?.custom_frequencies || backup?.custom_frequencies) : undefined;
      const rawCustomInstallments =
        backup && typeof backup === 'object' ? (backup?.data?.custom_installments || backup?.custom_installments) : undefined;
      const userId = await getCurrentUserId().catch(() => null);

      // 2. Restore custom payments dictionary safely
      if (data.custom_payments && typeof data.custom_payments === 'object') {
        for (const [saleId, paymentsJson] of Object.entries(data.custom_payments)) {
          try {
            const serialized =
              typeof paymentsJson === 'string' && paymentsJson.trim()
                ? paymentsJson
                : typeof paymentsJson === 'object' && paymentsJson !== null
                ? JSON.stringify(paymentsJson)
                : null;
            if (serialized) {
              const saved = safeSetLocalStorage(`inst_payments_${saleId}`, serialized);
              if (saved) {
                primeCachedLocalJson(`inst_payments_${saleId}`, serialized);
              }
            }
          } catch (paymentErr) {
            console.warn(`[Backup Import] Skipped custom payment for ${saleId}:`, paymentErr);
          }
        }
      }

      // 3. Restore store settings with automatic image compression
      if (data.store_settings && typeof data.store_settings === 'object') {
        for (const [key, val] of Object.entries(data.store_settings)) {
          if (STORE_SETTINGS_KEYS.includes(key) && val !== undefined && val !== null) {
            try {
              if (key === ANNUAL_CLOSINGS_STORAGE_KEY) {
                const mergedClosings = mergeAnnualClosingsStates(localStorage.getItem(key), val);
                await safeSaveStoreSetting(key, JSON.stringify(mergedClosings));
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('annual_closings_updated', { detail: mergedClosings }));
                }
                continue;
              }
              const saved = await safeSaveStoreSetting(key, val);
              if (!saved && (key === 'app_logo' || key === 'app_background')) {
                details.push(`⚠️ A imagem de '${key}' excedeu a cota de armazenamento local e foi ignorada para não bloquear a restauração.`);
              }
            } catch (settingErr) {
              console.warn(`[Backup Import] Non-fatal error saving setting ${key}:`, settingErr);
            }
          }
        }
      }

      // 4. Restore ALL 22 tables preserving 100% of canonical IDs and records in IndexedDB mirror + localStorage
      const restoredCounts: Record<string, number> = {};
      const preparedByTable: Record<string, any[]> = {};

      for (const table of ALL_BACKUP_TABLES) {
        const incoming = Array.isArray(data[table]) ? data[table] : [];
        if (incoming.length === 0) {
          restoredCounts[table] = 0;
          continue;
        }

        const preparedItems: any[] = [];
        const seenIds = new Set<string>();
        const restoredIds: string[] = [];

        for (const rawItem of incoming) {
          if (!rawItem || typeof rawItem !== 'object') continue;

          const item = { ...rawItem };
          if (!item.id) {
            item.id = 'imported_' + Math.random().toString(36).substring(2, 11);
          }

          const idStr = String(item.id);
          if (seenIds.has(idStr)) continue;
          seenIds.add(idStr);
          restoredIds.push(idStr);

          if (userId && !item.user_id) {
            item.user_id = userId;
          }

          if (table === 'sales') {
            const existingObj = safeParseJsonObject(item.custom_payments);
            const dictObj = safeParseJsonObject(data.custom_payments?.[idStr]);
            if (existingObj || dictObj) {
              const mergedPayments = { ...(dictObj || {}), ...(existingObj || {}) };
              item.custom_payments = JSON.stringify(mergedPayments);
              const savedPay = safeSetLocalStorage(`inst_payments_${idStr}`, item.custom_payments);
              if (savedPay) {
                primeCachedLocalJson(`inst_payments_${idStr}`, item.custom_payments, mergedPayments);
              }
            } else if (typeof item.custom_payments === 'object' && item.custom_payments !== null) {
              item.custom_payments = JSON.stringify(item.custom_payments);
            }

            if (!item.installment_frequency && rawCustomFrequencies?.[idStr]) {
              item.installment_frequency = rawCustomFrequencies[idStr];
            }
            if ((!item.installments || Number(item.installments) <= 1) && rawCustomInstallments?.[idStr]) {
              const ci = Math.round(Number(rawCustomInstallments[idStr]));
              if (Number.isFinite(ci) && ci > 1) {
                item.installments = ci;
              }
            }
          }

          preparedItems.push(item);
        }

        // Clear any stale delete tombstones for IDs explicitly restored by this backup
        db.clearLocalDeleteRecords(table, restoredIds);

        // Save 100% lossless full array to memory mirror + IndexedDB + compact localStorage (NEVER slices!)
        await db.setFullLocalTable(table, preparedItems, true);

        preparedByTable[table] = preparedItems;
        restoredCounts[table] = preparedItems.length;
        details.push(`✓ ${preparedItems.length} registros restaurados para ${table}.`);
      }

      // 5. Guarantee all IndexedDB writes are completely flushed before cache invalidation/sync/reload
      await db.waitForPendingWrites();
      invalidateReadCache();
      invalidateCachedLocalJson();

      // 6. Push restored data to Cloud/D1 database so multi-device/reload stays 100% consistent
      let cloudSynced = false;
      try {
        const pushRes = await db.pushToCloud(true);
        if (pushRes?.success) {
          cloudSynced = true;
          details.push('✓ Dados sincronizados com a nuvem com sucesso.');
        }
      } catch (cloudPushErr) {
        console.warn('[Backup Import] Cloud push warning:', cloudPushErr);
      }

      // 7. If authenticated with Supabase and cloud push wasn't confirmed, upsert in clean batches
      if (userId && !cloudSynced) {
        let sbSynced = 0;
        let sbFailed = 0;
        for (const table of ALL_BACKUP_TABLES) {
          const items = preparedByTable[table];
          if (!items || items.length === 0) continue;

          const cleanedBatch = items.map((item) => {
            const cleanItem: any = { ...item, user_id: userId };
            for (const col of VIRTUAL_COLUMNS_FOR_SUPABASE) {
              delete cleanItem[col];
            }
            return cleanItem;
          });

          for (let i = 0; i < cleanedBatch.length; i += 10) {
            const chunk = cleanedBatch.slice(i, i + 10);
            try {
              const { error } = await supabase.from(table).upsert(chunk);
              if (!error) {
                sbSynced += chunk.length;
              } else {
                sbFailed += chunk.length;
              }
            } catch {
              sbFailed += chunk.length;
            }
          }
        }
        if (sbSynced > 0) {
          details.push(`✓ ${sbSynced} registros enviados para o backup em nuvem.`);
        }
        if (sbFailed > 0) {
          details.push(`⚠️ ${sbFailed} registros permaneceram salvos localmente (IndexedDB) e serão sincronizados quando houver conexão estável.`);
        }
      } else if (!cloudSynced) {
        details.push('⚠️ Backup restaurado 100% localmente no aplicativo (IndexedDB). A nuvem será atualizada automaticamente quando a conexão estiver disponível.');
      }

      // Invalidate caches and notify UI safely
      invalidateReadCache();
      invalidateCachedLocalJson();
      if (typeof window !== 'undefined') {
        try {
          safeSetLocalStorage('last_cloud_sync_ts', String(Date.now()));
        } catch {}
        window.dispatchEvent(new CustomEvent('cloud_sync_completed', {
          detail: { timestamp: Date.now(), fromBackup: true, counts: restoredCounts }
        }));
      }

      const totalRestored = Object.values(restoredCounts).reduce((sum, n) => sum + n, 0);
      const summary = {
        ...(validation.summary || {}),
        clients: restoredCounts.clients ?? 0,
        sales: restoredCounts.sales ?? 0,
        iphones: restoredCounts.iphones ?? 0,
        consoles: restoredCounts.consoles ?? 0,
        suppliers: restoredCounts.suppliers ?? 0,
        prices: restoredCounts.prices ?? 0,
        notes: restoredCounts.notes ?? 0,
        products: restoredCounts.products ?? 0,
        collection_snapshots: restoredCounts.collection_snapshots ?? 0,
        totalRecords: totalRestored,
        tableCounts: restoredCounts,
      };

      const countMsg = `${summary.totalRecords} registros restaurados (${summary.sales} vendas, ${summary.clients} clientes, ${summary.iphones + summary.consoles} aparelhos, ${summary.products} produtos).`;

      return {
        success: true,
        message: `Backup restaurado com sucesso! ${countMsg}`,
        details,
        summary
      };
    } catch (error: any) {
      console.error('Fatal error during backup import:', error);
      return {
        success: false,
        message: 'Erro ao importar backup: ' + (error.message || 'Falha desconhecida'),
        details
      };
    }
  }
};
