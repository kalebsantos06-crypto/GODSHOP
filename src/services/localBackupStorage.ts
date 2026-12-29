import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { saveAs } from 'file-saver';
import { toast } from 'sonner';
import { checkAndRequestStoragePermission } from '../utils/permissionUtils';
import { saveBackupUsingNativeFolderPicker, shareBackupToAllApps } from './nativeBackupSaver';

export interface LocalBackupItem {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  sizeBytes: number;
  isAuto: boolean;
  itemCount?: number;
  content?: string;
}

const STORAGE_KEY_METADATA = 'godshop_local_backups_metadata';
const IDB_NAME = 'godshop_local_backups_idb';
const IDB_STORE = 'contents';
const IDB_VERSION = 1;
const memoryContentCache = new Map<string, string>();

function openBackupsDB(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutBackup(key: string, content: string): Promise<void> {
  if (!key || !content) return;
  const db = await openBackupsDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(content, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      resolve();
    }
  });
}

async function idbGetBackup(key: string): Promise<string | null> {
  if (!key) return null;
  const db = await openBackupsDB();
  if (!db) return null;
  return new Promise<string | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        const val = typeof req.result === 'string' ? req.result : null;
        db.close();
        resolve(val);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

async function idbDeleteBackup(key: string): Promise<void> {
  if (!key) return;
  const db = await openBackupsDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      resolve();
    }
  });
}

function triggerFileDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  try {
    saveAs(blob, filename);
    return;
  } catch {
    // Fallback to direct anchor download
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {}
  }, 1500);
}

export const localBackupStorage = {
  /**
   * Obtém a lista de metadados salvos localmente
   */
  getStoredMetadata(): LocalBackupItem[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_METADATA);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  },

  /**
   * Salva metadados e guarda o conteúdo completo em IndexedDB (Web/EXE/APK)
   */
  saveMetadata(item: LocalBackupItem): void {
    try {
      const { content, ...itemWithoutContent } = item;

      if (content) {
        memoryContentCache.set(itemWithoutContent.name, content);
        memoryContentCache.set(itemWithoutContent.id, content);
        void Promise.all([
          idbPutBackup(itemWithoutContent.name, content),
          idbPutBackup(itemWithoutContent.id, content),
        ]);
      }

      const list = this.getStoredMetadata();
      const filtered = list.filter(
        (b) => b.name !== itemWithoutContent.name && b.id !== itemWithoutContent.id
      );
      filtered.unshift(itemWithoutContent);
      const trimmed = filtered.slice(0, 50);
      localStorage.setItem(STORAGE_KEY_METADATA, JSON.stringify(trimmed));

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('godshop_local_backups_updated'));
      }
    } catch (e) {
      console.warn('Erro ao salvar metadados de backup:', e);
    }
  },

  /**
   * Remove metadados de um backup
   */
  removeMetadata(nameOrId: string): void {
    if (!nameOrId) return;
    try {
      const list = this.getStoredMetadata();
      const updated = list.filter((b) => b.name !== nameOrId && b.id !== nameOrId);
      localStorage.setItem(STORAGE_KEY_METADATA, JSON.stringify(updated));
    } catch (e) {
      console.warn('Erro ao remover metadados:', e);
    }
  },

  /**
   * Lista todos os backups disponíveis (combina arquivos físicos no Android com metadados registrados)
   */
  async listBackups(): Promise<LocalBackupItem[]> {
    const metadataList = this.getStoredMetadata();
    const mapByName = new Map<string, LocalBackupItem>();

    for (const item of metadataList) {
      mapByName.set(item.name, item);
    }

    if (Capacitor.isNativePlatform()) {
      try {
        const dirResult = await Filesystem.readdir({
          path: '',
          directory: Directory.Documents,
        });

        if (dirResult && Array.isArray(dirResult.files)) {
          for (const file of dirResult.files) {
            const fileName = typeof file === 'string' ? file : file.name;
            if (
              fileName &&
              fileName.endsWith('.json') &&
              (fileName.includes('backup') || fileName.includes('godshop'))
            ) {
              if (!mapByName.has(fileName)) {
                let sizeBytes = 1024 * 10;
                let createdAt = new Date().toISOString();

                try {
                  const stat = await Filesystem.stat({
                    path: fileName,
                    directory: Directory.Documents,
                  });
                  if (stat) {
                    sizeBytes = stat.size || sizeBytes;
                    if (stat.mtime) {
                      createdAt = new Date(stat.mtime).toISOString();
                    }
                  }
                } catch {}

                const isAuto =
                  fileName.toLowerCase().includes('diario') ||
                  fileName.toLowerCase().includes('auto');
                mapByName.set(fileName, {
                  id: 'file_' + fileName,
                  name: fileName,
                  path: fileName,
                  createdAt,
                  sizeBytes,
                  isAuto,
                });
              } else {
                const existing = mapByName.get(fileName)!;
                try {
                  const stat = await Filesystem.stat({
                    path: fileName,
                    directory: Directory.Documents,
                  });
                  if (stat && stat.size) {
                    existing.sizeBytes = stat.size;
                  }
                } catch {}
              }
            }
          }
        }
      } catch (nativeErr) {
        console.warn('Não foi possível ler diretório Documents nativo:', nativeErr);
      }
    }

    const results = Array.from(mapByName.values());
    results.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    return results;
  },

  /**
   * Lê o conteúdo JSON de um backup (Filesystem nativo -> memória -> IndexedDB)
   */
  async readBackupContent(item: LocalBackupItem): Promise<string | null> {
    if (Capacitor.isNativePlatform()) {
      const dirs = [Directory.Documents, Directory.Cache, Directory.ExternalStorage];
      for (const dir of dirs) {
        if (!dir) continue;
        try {
          const fileData = await Filesystem.readFile({
            path: item.name,
            directory: dir,
            encoding: Encoding.UTF8,
          });
          if (typeof fileData.data === 'string' && fileData.data.trim()) {
            return fileData.data;
          }
        } catch {}
      }
    }

    if (item.content && item.content.trim()) {
      return item.content;
    }

    const memByName = memoryContentCache.get(item.name);
    if (memByName && memByName.trim()) {
      return memByName;
    }

    const memById = memoryContentCache.get(item.id);
    if (memById && memById.trim()) {
      return memById;
    }

    const byName = await idbGetBackup(item.name);
    if (byName && byName.trim()) {
      return byName;
    }

    const byId = await idbGetBackup(item.id);
    if (byId && byId.trim()) {
      return byId;
    }

    return null;
  },

  /**
   * Exporta um backup permitindo escolher qualquer pasta no aparelho (SAF)
   * ou abrir o seletor universal com todos os aplicativos instalados.
   */
  async exportOrShareBackup(
    item: LocalBackupItem,
    mode: 'picker' | 'share_all' = 'picker'
  ): Promise<boolean> {
    const content = await this.readBackupContent(item);
    const safeName = item.name.endsWith('.json') ? item.name : `${item.name}.json`;

    if (mode === 'picker' && content) {
      const pickerStatus = await saveBackupUsingNativeFolderPicker(safeName, content);
      if (pickerStatus === 'saved') {
        toast.success(`Backup "${safeName}" salvo na pasta selecionada!`);
        return true;
      }
      if (pickerStatus === 'cancelled') {
        return true;
      }
    }

    if (Capacitor.isNativePlatform()) {
      try {
        await checkAndRequestStoragePermission().catch(() => false);

        let targetDir = Directory.Documents;
        let fileUri: { uri?: string } | null = null;

        try {
          let fileExists = false;
          try {
            await Filesystem.stat({ path: safeName, directory: targetDir });
            fileExists = true;
          } catch {
            fileExists = false;
          }

          if (!fileExists && content) {
            await Filesystem.writeFile({
              path: safeName,
              data: content,
              directory: targetDir,
              encoding: Encoding.UTF8,
              recursive: true,
            });
          }

          fileUri = await Filesystem.getUri({ path: safeName, directory: targetDir });
        } catch {
          if (content) {
            targetDir = Directory.Cache;
            await Filesystem.writeFile({
              path: safeName,
              data: content,
              directory: targetDir,
              encoding: Encoding.UTF8,
              recursive: true,
            });
            fileUri = await Filesystem.getUri({ path: safeName, directory: targetDir });
          }
        }

        if (fileUri && fileUri.uri) {
          const opened = await shareBackupToAllApps(
            fileUri.uri,
            safeName,
            `Backup GODSHOP - ${safeName}`
          );
          if (opened) {
            toast.success('Seletor de aplicativos aberto!');
            return true;
          }
        }
      } catch (shareErr: any) {
        const msg = String(shareErr?.message || '').toLowerCase();
        if (msg.includes('cancel') || msg.includes('dismiss')) {
          return true;
        }
        console.warn('Erro ao compartilhar backup nativo, tentando download direto:', shareErr);
      }
    }

    if (!content) {
      toast.error(
        'O conteúdo deste registro antigo não está armazenado localmente. Gere um novo backup pelo botão acima para exportar.'
      );
      return false;
    }

    try {
      triggerFileDownload(content, safeName);
      toast.success(`Backup "${safeName}" exportado com sucesso!`);
      return true;
    } catch (webErr) {
      console.error('Erro ao baixar backup:', webErr);
      toast.error('Não foi possível realizar o download do arquivo.');
      return false;
    }
  },

  /**
   * Exclui um backup individual do armazenamento nativo, IndexedDB e lista local
   */
  async deleteBackup(item: LocalBackupItem): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      const dirs = [Directory.Documents, Directory.Cache, Directory.ExternalStorage];
      for (const dir of dirs) {
        if (!dir) continue;
        try {
          await Filesystem.deleteFile({
            path: item.name,
            directory: dir,
          });
        } catch {}
      }
    }

    memoryContentCache.delete(item.name);
    memoryContentCache.delete(item.id);
    await Promise.all([
      idbDeleteBackup(item.name),
      idbDeleteBackup(item.id),
    ]);

    this.removeMetadata(item.name);
    this.removeMetadata(item.id);
    if (item.name) {
      this.removeMetadata(`file_${item.name}`);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('godshop_local_backups_updated'));
    }

    return true;
  },
};
