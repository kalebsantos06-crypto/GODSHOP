/**
 * Web Audio API Sound Synthesizer + Custom Internal Storage Audio Player
 * Works across all browsers, Windows (.exe Electron), and Android APKs (Capacitor).
 */

export interface StoredCustomSound {
  name: string;
  mimeType: string;
  size: number;
  dataUrl: string;
  updatedAt: string;
}

const CUSTOM_SOUND_IDB_NAME = 'godshop_custom_sounds_idb';
const CUSTOM_SOUND_STORE = 'sounds';
const CUSTOM_SOUND_KEY = 'notification_custom_sound';
const CUSTOM_SOUND_META_KEY = 'godshop_custom_sound_meta';
const MAX_CUSTOM_SOUND_BYTES = 5 * 1024 * 1024; // 5 MB

function openCustomSoundDB(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(CUSTOM_SOUND_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CUSTOM_SOUND_STORE)) {
          db.createObjectStore(CUSTOM_SOUND_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSaveCustomSound(record: StoredCustomSound): Promise<boolean> {
  const db = await openCustomSoundDB();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_SOUND_STORE, 'readwrite');
      tx.objectStore(CUSTOM_SOUND_STORE).put(record, CUSTOM_SOUND_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      resolve(false);
    }
  });
}

async function idbGetCustomSound(): Promise<StoredCustomSound | null> {
  const db = await openCustomSoundDB();
  if (!db) return null;
  return new Promise<StoredCustomSound | null>((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_SOUND_STORE, 'readonly');
      const req = tx.objectStore(CUSTOM_SOUND_STORE).get(CUSTOM_SOUND_KEY);
      req.onsuccess = () => {
        const result = req.result as StoredCustomSound | undefined;
        db.close();
        resolve(result && typeof result.dataUrl === 'string' ? result : null);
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

async function idbDeleteCustomSound(): Promise<void> {
  const db = await openCustomSoundDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_SOUND_STORE, 'readwrite');
      tx.objectStore(CUSTOM_SOUND_STORE).delete(CUSTOM_SOUND_KEY);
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

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Não foi possível ler o arquivo de áudio.'));
      }
    };
    reader.onerror = () => reject(new Error('Erro ao acessar arquivo de áudio do armazenamento interno.'));
    reader.readAsDataURL(file);
  });
}

function verifyAudioPlayable(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof Audio === 'undefined') {
      resolve();
      return;
    }
    const audio = new Audio();
    let settled = false;
    const finish = (ok: boolean, errMsg?: string) => {
      if (settled) return;
      settled = true;
      audio.oncanplaythrough = null;
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.src = '';
      if (ok) resolve();
      else reject(new Error(errMsg || 'Formato de áudio não suportado neste dispositivo.'));
    };

    const timeout = setTimeout(() => finish(true), 2000);
    audio.onloadedmetadata = () => {
      clearTimeout(timeout);
      finish(true);
    };
    audio.oncanplaythrough = () => {
      clearTimeout(timeout);
      finish(true);
    };
    audio.onerror = () => {
      clearTimeout(timeout);
      finish(false, 'Arquivo inválido ou formato de áudio incompatível.');
    };
    audio.src = src;
    audio.load();
  });
}

class SoundService {
  private audioCtx: AudioContext | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private cachedCustomSound: StoredCustomSound | null = null;
  private preloadPromise: Promise<StoredCustomSound | null> | null = null;
  private activeAudioElement: HTMLAudioElement | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      void this.preloadCustomSound();
    }
  }

  private getVolumePercent(overrideVolume?: number): number {
    if (typeof overrideVolume === 'number' && Number.isFinite(overrideVolume)) {
      return Math.max(10, Math.min(200, Math.round(overrideVolume)));
    }
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('godshop_notification_config');
        if (raw) {
          const parsed = JSON.parse(raw);
          const v = Number(parsed?.soundVolume);
          if (Number.isFinite(v) && v >= 10 && v <= 200) {
            return Math.round(v);
          }
        }
      }
    } catch {}
    return 120;
  }

  private getToneGain(baseGain: number, overrideVolume?: number): number {
    const pct = this.getVolumePercent(overrideVolume);
    // Elevate base gain so 100% is clear and 200% is distinctly louder without harsh clipping
    const scaled = baseGain * 2.2 * (pct / 100);
    return Math.max(0.02, Math.min(1.4, scaled));
  }

  private getOutputNode(ctx: AudioContext): AudioNode {
    if (!this.compressorNode || this.compressorNode.context !== ctx) {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-12, ctx.currentTime);
      comp.knee.setValueAtTime(18, ctx.currentTime);
      comp.ratio.setValueAtTime(6, ctx.currentTime);
      comp.attack.setValueAtTime(0.003, ctx.currentTime);
      comp.release.setValueAtTime(0.18, ctx.currentTime);
      comp.connect(ctx.destination);
      this.compressorNode = comp;
    }
    return this.compressorNode;
  }

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx) {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioContextClass) {
        this.audioCtx = new AudioContextClass();
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  public async preloadCustomSound(): Promise<StoredCustomSound | null> {
    if (this.cachedCustomSound) return this.cachedCustomSound;
    if (!this.preloadPromise) {
      this.preloadPromise = idbGetCustomSound()
        .then((record) => {
          this.cachedCustomSound = record;
          return record;
        })
        .catch(() => null)
        .finally(() => {
          this.preloadPromise = null;
        });
    }
    return this.preloadPromise;
  }

  public getCustomSoundInfo(): { name: string; size: number; mimeType: string } | null {
    if (this.cachedCustomSound) {
      return {
        name: this.cachedCustomSound.name,
        size: this.cachedCustomSound.size,
        mimeType: this.cachedCustomSound.mimeType,
      };
    }
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CUSTOM_SOUND_META_KEY) : null;
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.name === 'string') {
        return {
          name: parsed.name,
          size: Number(parsed.size) || 0,
          mimeType: String(parsed.mimeType || 'audio/*'),
        };
      }
    } catch {}
    return null;
  }

  public hasCustomSoundLoaded(): boolean {
    return Boolean(this.cachedCustomSound?.dataUrl);
  }

  public async saveCustomNotificationSound(
    file: File
  ): Promise<{ name: string; size: number; mimeType: string }> {
    const extAllowed = /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm|mp4)$/i.test(file.name);
    if (!file.type.startsWith('audio/') && !extAllowed) {
      throw new Error('Selecione um arquivo de áudio válido (MP3, WAV, OGG, M4A ou AAC).');
    }
    if (file.size > MAX_CUSTOM_SOUND_BYTES) {
      throw new Error('O arquivo de áudio deve ter no máximo 5 MB.');
    }

    const dataUrl = await readFileAsDataUrl(file);
    await verifyAudioPlayable(dataUrl);

    const record: StoredCustomSound = {
      name: file.name,
      mimeType: file.type || 'audio/mpeg',
      size: file.size,
      dataUrl,
      updatedAt: new Date().toISOString(),
    };

    const saved = await idbSaveCustomSound(record);
    if (!saved) {
      throw new Error('Não foi possível gravar o áudio no armazenamento local do app.');
    }

    this.cachedCustomSound = record;
    try {
      localStorage.setItem(
        CUSTOM_SOUND_META_KEY,
        JSON.stringify({ name: record.name, size: record.size, mimeType: record.mimeType })
      );
    } catch {}

    return {
      name: record.name,
      size: record.size,
      mimeType: record.mimeType,
    };
  }

  public async clearCustomNotificationSound(): Promise<void> {
    this.stopCustomPlayback();
    this.cachedCustomSound = null;
    await idbDeleteCustomSound();
    try {
      localStorage.removeItem(CUSTOM_SOUND_META_KEY);
    } catch {}
  }

  public stopCustomPlayback(): void {
    if (this.activeAudioElement) {
      try {
        this.activeAudioElement.pause();
        this.activeAudioElement.currentTime = 0;
      } catch {}
      this.activeAudioElement = null;
    }
  }

  public async playCustomSound(volumeOverride?: number): Promise<boolean> {
    try {
      const record = this.cachedCustomSound || (await this.preloadCustomSound());
      if (!record?.dataUrl || typeof Audio === 'undefined') {
        return false;
      }

      this.stopCustomPlayback();
      const pct = this.getVolumePercent(volumeOverride);
      const audio = new Audio(record.dataUrl);
      audio.volume = Math.max(0.05, Math.min(1, pct / 100));
      this.activeAudioElement = audio;

      // Apply Web Audio GainNode boost when volume > 100%
      if (pct > 100) {
        try {
          const ctx = this.getContext();
          if (ctx) {
            const source = ctx.createMediaElementSource(audio);
            const gainNode = ctx.createGain();
            gainNode.gain.setValueAtTime(Math.min(2.2, pct / 100), ctx.currentTime);
            source.connect(gainNode);
            gainNode.connect(this.getOutputNode(ctx));
          }
        } catch {
          // Safe fallback: audio already plays at volume = 1.0
        }
      }

      audio.onended = () => {
        if (this.activeAudioElement === audio) {
          this.activeAudioElement = null;
        }
      };

      await audio.play();
      return true;
    } catch (e) {
      console.warn('[SoundService] Custom audio playback fallback to chime:', e);
      return false;
    }
  }

  public playNotificationChime(volumeOverride?: number): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const out = this.getOutputNode(ctx);

      // Tone 1 (E5)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(659.25, now); // E5
      gain1.gain.setValueAtTime(this.getToneGain(0.18, volumeOverride), now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.38);

      osc1.connect(gain1);
      gain1.connect(out);
      osc1.start(now);
      osc1.stop(now + 0.38);

      // Tone 2 (B5)
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(987.77, now + 0.15); // B5
      gain2.gain.setValueAtTime(this.getToneGain(0.24, volumeOverride), now + 0.15);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.65);

      osc2.connect(gain2);
      gain2.connect(out);
      osc2.start(now + 0.15);
      osc2.stop(now + 0.65);
    } catch (e) {
      console.warn('[SoundService] Audio playback warning:', e);
    }
  }

  public playSuccessBeep(volumeOverride?: number): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.22); // G5

      gain.gain.setValueAtTime(this.getToneGain(0.2, volumeOverride), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

      osc.connect(gain);
      gain.connect(this.getOutputNode(ctx));
      osc.start(now);
      osc.stop(now + 0.34);
    } catch (e) {}
  }

  public playAlertBeep(volumeOverride?: number): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(330, now + 0.16);

      gain.gain.setValueAtTime(this.getToneGain(0.18, volumeOverride), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);

      osc.connect(gain);
      gain.connect(this.getOutputNode(ctx));
      osc.start(now);
      osc.stop(now + 0.38);
    } catch (e) {}
  }

  public playBellTone(volumeOverride?: number): void {
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1174.66, now + 0.14);

      gain.gain.setValueAtTime(this.getToneGain(0.22, volumeOverride), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

      osc.connect(gain);
      gain.connect(this.getOutputNode(ctx));
      osc.start(now);
      osc.stop(now + 0.48);
    } catch (e) {}
  }

  public playByTone(tone: 'chime' | 'bell' | 'alert' | 'custom' = 'chime', volumeOverride?: number): void {
    if (tone === 'custom') {
      void this.playCustomSound(volumeOverride).then((played) => {
        if (!played) {
          this.playNotificationChime(volumeOverride);
        }
      });
      return;
    }

    this.stopCustomPlayback();
    if (tone === 'bell') {
      this.playBellTone(volumeOverride);
    } else if (tone === 'alert') {
      this.playAlertBeep(volumeOverride);
    } else {
      this.playNotificationChime(volumeOverride);
    }
  }
}

export const soundService = new SoundService();
