import fs from 'fs';
import path from 'path';
import os from 'os';
import { app } from 'electron';
import { AppSettings, DownloadItem, MediaItem, StoreSchema } from './types';

const DEFAULT_SETTINGS: AppSettings = {
  apiId: 0,
  apiHash: '',
  downloadDir: path.join(os.homedir(), 'Downloads', 'Teleflix'),
  maxConcurrentDownloads: 2,
  preferredPlayer: 'auto',
  customPlayerPath: '',
  alwaysResume: false,
  autoClearCacheOnExit: true,
  defaultOpenChannels: false,
  prefetchBufferMb: 32,
  launchOnStartup: false,
  runInBackground: false,
  monitoredChannels: []
};

function createDefaultStore(): StoreSchema {
  return {
    settings: { ...DEFAULT_SETTINGS },
    myList: [],
    watchHistory: [],
    resumePoints: {},
    downloads: []
  };
}

export class LocalStore {
  private filePath: string;
  private data: StoreSchema;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'teleflix-store.json');
    this.data = this.load();
  }

  private load(): StoreSchema {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<StoreSchema>;
        return {
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          myList: Array.isArray(parsed.myList) ? parsed.myList : [],
          watchHistory: Array.isArray(parsed.watchHistory) ? parsed.watchHistory : [],
          resumePoints: parsed.resumePoints || {},
          downloads: Array.isArray(parsed.downloads) ? parsed.downloads : []
        };
      }
    } catch {
      // Fallback to clean defaults on corrupt store
    }
    return createDefaultStore();
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf-8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[LocalStore] Save failed:', err);
    }
  }

  getSettings(): AppSettings {
    return { ...this.data.settings };
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.data.settings = { ...this.data.settings, ...patch };
    this.save();
    return this.getSettings();
  }

  getMyList(): MediaItem[] {
    return this.data.myList;
  }

  toggleMyList(item: MediaItem): { bookmarked: boolean; items: MediaItem[] } {
    const idx = this.data.myList.findIndex((x) => x.id === item.id);
    let bookmarked = false;
    if (idx >= 0) {
      this.data.myList.splice(idx, 1);
      bookmarked = false;
    } else {
      this.data.myList.unshift(item);
      bookmarked = true;
    }
    this.save();
    return { bookmarked, items: this.data.myList };
  }

  clearMyList(): void {
    this.data.myList = [];
    this.save();
  }

  getWatchHistory(): MediaItem[] {
    return this.data.watchHistory;
  }

  addWatchHistory(item: MediaItem): void {
    const cleanItem: MediaItem = {
      ...item,
      type: item.type === 'telegram_media' || item.type === 'history_group' ? item.type : 'telegram_media'
    };
    this.data.watchHistory = this.data.watchHistory.filter((x) => x.id !== cleanItem.id);
    this.data.watchHistory.unshift(cleanItem);
    if (this.data.watchHistory.length > 300) {
      this.data.watchHistory = this.data.watchHistory.slice(0, 300);
    }
    this.save();
  }

  removeWatchHistory(id: string): MediaItem[] {
    this.data.watchHistory = this.data.watchHistory.filter((x) => x.id !== id);
    delete this.data.resumePoints[id];
    this.save();
    return this.data.watchHistory;
  }

  clearWatchHistory(): void {
    this.data.watchHistory = [];
    this.data.resumePoints = {};
    this.save();
  }

  getResumePoint(id: string): { positionMs: number; durationMs: number } | null {
    const p = this.data.resumePoints[id];
    return p ? { positionMs: p.positionMs, durationMs: p.durationMs } : null;
  }

  setResumePoint(id: string, positionMs: number, durationMs: number): void {
    const completed = durationMs > 0 && positionMs >= durationMs * 0.92;
    if (positionMs <= 3000 || completed) {
      delete this.data.resumePoints[id];
    } else {
      this.data.resumePoints[id] = { positionMs, durationMs, updatedAt: Date.now() };
    }
    this.save();
  }

  getDownloads(): DownloadItem[] {
    return this.data.downloads;
  }

  saveDownloads(items: DownloadItem[]): void {
    this.data.downloads = items;
    this.save();
  }
}
