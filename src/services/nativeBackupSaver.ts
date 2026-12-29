import { Capacitor, registerPlugin } from '@capacitor/core';
import { Share } from '@capacitor/share';

interface BackupFileSaverPlugin {
  saveWithFolderPicker(options: {
    fileName: string;
    content: string;
    mimeType?: string;
  }): Promise<{ saved: boolean; cancelled?: boolean; uri?: string }>;
  shareToAllApps(options: {
    fileUri: string;
    title?: string;
    mimeType?: string;
  }): Promise<{ completed: boolean }>;
}

const NativeBackupFileSaver = registerPlugin<BackupFileSaverPlugin>('BackupFileSaver');

/**
 * Opens the native Android SAF folder/location picker (ACTION_CREATE_DOCUMENT)
 * so the user sees all storage locations/providers (Internal Storage, Downloads,
 * Documents, SD Card, Google Drive, OneDrive, etc.) and picks any folder to save.
 */
export async function saveBackupUsingNativeFolderPicker(
  fileName: string,
  content: string
): Promise<'saved' | 'cancelled' | 'unavailable'> {
  const safeName = fileName.endsWith('.json') ? fileName : `${fileName}.json`;

  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      const res = await NativeBackupFileSaver.saveWithFolderPicker({
        fileName: safeName,
        content,
        mimeType: 'application/json',
      });
      if (res?.saved) return 'saved';
      if (res?.cancelled) return 'cancelled';
    } catch (err) {
      console.warn('[NativeBackupSaver] saveWithFolderPicker fallback:', err);
    }
    return 'unavailable';
  }

  // Modern Desktop browsers supporting File System Access API
  if (typeof window !== 'undefined' && typeof (window as any).showSaveFilePicker === 'function') {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: safeName,
        types: [
          {
            description: 'Arquivo de Backup JSON',
            accept: { 'application/json': ['.json'] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return 'saved';
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'cancelled';
    }
  }

  return 'unavailable';
}

/**
 * Opens the Android chooser using universal wildcard MIME type without mixing EXTRA_TEXT,
 * ensuring ALL installed apps (file managers, Drive, WhatsApp, email, etc.) appear.
 */
export async function shareBackupToAllApps(
  fileUri: string,
  fileName: string,
  title?: string
): Promise<boolean> {
  if (!fileUri) return false;

  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      await NativeBackupFileSaver.shareToAllApps({
        fileUri,
        title: title || `Salvar ou Compartilhar ${fileName}`,
        mimeType: '*/*',
      });
      return true;
    } catch (err) {
      console.warn('[NativeBackupSaver] shareToAllApps fallback to @capacitor/share:', err);
    }
  }

  try {
    // Pass files array WITHOUT text so SharePlugin does not downgrade to text/plain
    await Share.share({
      title: title || `Backup GODSHOP - ${fileName}`,
      files: [fileUri],
      dialogTitle: 'Selecionar aplicativo ou pasta para salvar',
    });
    return true;
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('cancel') || msg.includes('dismiss')) return true;
    return false;
  }
}
