/**
 * Storage and Image Compression Utilities
 * Resiliently handles localStorage quota limits (QuotaExceededError)
 * and auto-compresses base64 images (app_logo, app_background, product photos)
 */

/**
 * Compresses an image data URI (or loads from URL) down to target dimensions and quality.
 * Typically reduces a 2MB - 5MB base64 image down to 15KB - 40KB.
 */
export async function compressBase64Image(
  dataUri: string,
  maxDimension = 320,
  quality = 0.72
): Promise<string> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return dataUri;
  }

  if (!dataUri || typeof dataUri !== 'string') {
    return dataUri;
  }

  // If not a data URI (e.g. a simple URL like '/logo.png') or already tiny (< 25KB), return as is
  if (!dataUri.startsWith('data:image/') || dataUri.length < 25000) {
    return dataUri;
  }

  return new Promise((resolve) => {
    try {
      const img = new Image();
      // Safe timeout in case image never loads
      const timeout = setTimeout(() => {
        resolve(dataUri);
      }, 3500);

      img.onload = () => {
        clearTimeout(timeout);
        try {
          let { width, height } = img;
          if (!width || !height) {
            resolve(dataUri);
            return;
          }

          if (width > height) {
            if (width > maxDimension) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            }
          } else {
            if (height > maxDimension) {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, width);
          canvas.height = Math.max(1, height);

          const ctx = canvas.getContext('2d', { alpha: true });
          if (!ctx) {
            resolve(dataUri);
            return;
          }

          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, width, height);

          // Test if webp is supported (offers smaller footprint and alpha support)
          let compressed: string | null = null;
          try {
            compressed = canvas.toDataURL('image/webp', quality);
            if (!compressed.startsWith('data:image/webp')) {
              compressed = null;
            }
          } catch {
            compressed = null;
          }

          // Fallback to jpeg or png
          if (!compressed) {
            const isPng = dataUri.startsWith('data:image/png');
            compressed = canvas.toDataURL(isPng ? 'image/png' : 'image/jpeg', quality);
          }

          // Only return compressed if it actually reduced size or succeeded
          if (compressed && compressed.length > 0 && compressed.length < dataUri.length) {
            resolve(compressed);
          } else {
            resolve(dataUri);
          }
        } catch (canvasErr) {
          console.warn('[compressBase64Image] Canvas compression error:', canvasErr);
          resolve(dataUri);
        }
      };

      img.onerror = () => {
        clearTimeout(timeout);
        resolve(dataUri);
      };

      img.src = dataUri;
    } catch {
      resolve(dataUri);
    }
  });
}

/**
 * Non-destructive helper that removes only redundant joined virtual relation
 * objects from `db_fallback_sales` (e.g. duplicated `sale.client` blob when
 * `sale.client_id` already exists). NEVER slices records or removes signatures,
 * payments, dates, photos, or documents.
 */
function compactSalesJsonWithoutDataLoss(raw: string): string | null {
  try {
    if (!raw || !raw.startsWith('[')) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;

    let changed = false;
    const compacted = parsed.map((item) => {
      if (!item || typeof item !== 'object') return item;
      let copy: any | null = null;
      const virtualKeys = [
        'iphone',
        'console',
        'supplier',
        'installments_list',
        'first_installment_date_formatted',
      ];
      for (const vk of virtualKeys) {
        if (vk in item) {
          if (!copy) copy = { ...item };
          delete copy[vk];
          changed = true;
        }
      }
      if (item.client && item.client_id) {
        if (!copy) copy = { ...item };
        delete copy.client;
        changed = true;
      }
      return copy || item;
    });

    if (!changed) return null;
    const result = JSON.stringify(compacted);
    return result.length < raw.length ? result : null;
  } catch {
    return null;
  }
}

/**
 * Safe pruning function to free up localStorage when quota is reached.
 * NEVER slices records (sales, clients, products, etc.) and NEVER strips
 * signatures or payment data.
 */
export function pruneLocalStorageQuota() {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      // Remove only disposable caches/logs (actual backups live safely in IndexedDB)
      if (
        k.startsWith('db_fallback_product_photos') ||
        k.startsWith('auto_sent_logs') ||
        k.startsWith('godshop_auto_backup')
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      try { localStorage.removeItem(k); } catch {}
    }

    // Compact redundant virtual relations in db_fallback_sales without dropping any record or signature
    try {
      const salesRaw = localStorage.getItem('db_fallback_sales');
      if (salesRaw && salesRaw.length > 50000) {
        const compacted = compactSalesJsonWithoutDataLoss(salesRaw);
        if (compacted) {
          localStorage.setItem('db_fallback_sales', compacted);
        }
      }
    } catch {}
  } catch {}
}

/**
 * Safely sets an item in localStorage, catching QuotaExceededError.
 * NEVER slices arrays or strips signatures/documents. Returns false honestly
 * if the value exceeds localStorage quota so callers can rely on IndexedDB/cloud.
 */
export function safeSetLocalStorage(key: string, value: string): boolean {
  if (typeof window === 'undefined' || !window.localStorage) {
    return false;
  }

  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err: any) {
    const isQuotaError =
      err?.name === 'QuotaExceededError' ||
      err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err?.code === 22 ||
      err?.code === 1014;

    if (isQuotaError) {
      // 1. Prune only disposable bloat (never truncates business records)
      pruneLocalStorageQuota();

      // 2. Retry full value as-is
      try {
        localStorage.setItem(key, value);
        return true;
      } catch {}

      // 3. For db_fallback_sales, remove only redundant joined relations (keeps 100% of records & signatures)
      if (key === 'db_fallback_sales') {
        const compacted = compactSalesJsonWithoutDataLoss(value);
        if (compacted) {
          try {
            localStorage.setItem(key, compacted);
            return true;
          } catch {}
        }
      }
    }

    // Return false honestly so caller persists full data in IndexedDB / cloud DB
    return false;
  }
}

/**
 * Safely saves store settings (specifically compressing heavy images like app_logo and app_background).
 * Returns true if successful or gracefully handled.
 */
export async function safeSaveStoreSetting(key: string, value: any): Promise<boolean> {
  if (value === undefined || value === null) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  let strVal = String(value);

  // If image data URI, compress before setting to localStorage
  if ((key === 'app_logo' || key === 'app_background') && strVal.startsWith('data:image/')) {
    const maxDim = key === 'app_logo' ? 300 : 800;
    try {
      strVal = await compressBase64Image(strVal, maxDim, 0.72);
    } catch (e) {
      console.warn(`[safeSaveStoreSetting] Compression failed for ${key}, trying original:`, e);
    }
  }

  const saved = safeSetLocalStorage(key, strVal);
  if (!saved && (key === 'app_logo' || key === 'app_background') && strVal.startsWith('data:image/')) {
    // Attempt aggressive compression if initial attempt exceeded quota
    try {
      const miniCompressed = await compressBase64Image(strVal, 160, 0.5);
      const retrySaved = safeSetLocalStorage(key, miniCompressed);
      if (retrySaved) return true;
    } catch {
      // Ignored
    }
    console.warn(`[safeSaveStoreSetting] Could not save '${key}' to localStorage due to browser quota limits.`);
    return false;
  }

  return saved;
}
