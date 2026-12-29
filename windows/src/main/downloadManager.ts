import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { DownloadItem, MediaItem, SplitDownloadOptions, TelegramVideoPart } from './types';
import { LocalStore } from './store';
import { TdlibService } from './tdlibService';
import { sanitizeFileName } from './mediaParser';
import { TeleflixLogger } from './logger';

export class DesktopDownloadManager extends EventEmitter {
  private items: DownloadItem[] = [];
  private activeIds = new Set<string>();
  private pausedOrCancelled = new Set<string>();

  constructor(
    private store: LocalStore,
    private tdlib: TdlibService,
    private logger: TeleflixLogger
  ) {
    super();
    this.items = store.getDownloads().map((it) =>
      it.status === 'downloading' || it.status === 'combining' ? { ...it, status: 'paused', speedBytesPerSec: 0 } : it
    );
  }

  getDownloads(): DownloadItem[] {
    return this.items;
  }

  hasActiveDownloadForFile(fileId: number): boolean {
    if (!fileId) return false;
    return this.items.some((d) => {
      if (d.status !== 'queued' && d.status !== 'downloading' && d.status !== 'combining') return false;
      if (d.fileId === fileId) return true;
      return Boolean(d.parts?.some((p) => p.fileId === fileId));
    });
  }

  private emitUpdate(): void {
    this.store.saveDownloads(this.items);
    this.emit('updated', this.items);
  }

  enqueueMediaItem(item: MediaItem, options?: SplitDownloadOptions): DownloadItem | null {
    if (item.type !== 'telegram_media' && item.type !== 'history_group') return null;
    const settings = this.store.getSettings();
    fs.mkdirSync(settings.downloadDir, { recursive: true });

    // Single part from a split pack
    if (options?.singlePart) {
      const p = options.singlePart;
      const safeName = sanitizeFileName(p.fileName);
      const id = `dl_${p.chatId}_${p.messageId}`;
      const dl: DownloadItem = {
        id,
        title: p.fileName,
        fileName: safeName,
        outputPath: path.join(settings.downloadDir, safeName),
        posterUrl: item.posterUrl,
        status: 'queued',
        downloadedBytes: 0,
        totalBytes: p.fileSize || 0,
        speedBytesPerSec: 0,
        isMultiPart: false,
        chatId: p.chatId,
        messageId: p.messageId,
        fileId: p.fileId,
        createdAt: Date.now()
      };
      this.items = [dl, ...this.items.filter((d) => d.id !== id)];
      this.pausedOrCancelled.delete(id);
      this.emitUpdate();
      this.processQueue();
      return dl;
    }

    // Download all parts separately
    if (item.parts && item.parts.length > 1 && options?.mode === 'separate') {
      const ordered = options.reverseOrder ? [...item.parts].reverse() : item.parts;
      let last: DownloadItem | null = null;
      ordered.forEach((p, idx) => {
        const safeName = sanitizeFileName(p.fileName || `${item.title}_part${idx + 1}.mkv`);
        const id = `dl_${p.chatId}_${p.messageId}`;
        const dl: DownloadItem = {
          id,
          title: `${item.title} (Part ${idx + 1})`,
          fileName: safeName,
          outputPath: path.join(settings.downloadDir, safeName),
          posterUrl: item.posterUrl,
          status: 'queued',
          downloadedBytes: 0,
          totalBytes: p.fileSize || 0,
          speedBytesPerSec: 0,
          isMultiPart: false,
          chatId: p.chatId,
          messageId: p.messageId,
          fileId: p.fileId,
          createdAt: Date.now()
        };
        this.items = [dl, ...this.items.filter((d) => d.id !== id)];
        this.pausedOrCancelled.delete(id);
        last = dl;
      });
      this.emitUpdate();
      this.processQueue();
      return last;
    }

    const isMultiPart = Boolean(item.parts && item.parts.length > 1);
    const orderedParts = isMultiPart
      ? options?.reverseOrder
        ? [...(item.parts || [])].reverse()
        : item.parts || []
      : undefined;

    const rawName = item.originalFileName || item.title;
    const safeName = sanitizeFileName(isMultiPart && !/\.\w{2,4}$/.test(rawName) ? `${rawName}.mkv` : rawName);
    const outputPath = path.join(settings.downloadDir, safeName);
    const id = `dl_${item.id}`;

    const existing = this.items.find((d) => d.id === id);
    if (existing && (existing.status === 'queued' || existing.status === 'downloading' || existing.status === 'combining')) {
      return existing;
    }

    const totalBytes = isMultiPart
      ? (orderedParts || []).reduce((acc, p) => acc + (p.fileSize || 0), 0)
      : item.fileSize || 0;

    const dl: DownloadItem = {
      id,
      title: item.title,
      fileName: safeName,
      outputPath,
      posterUrl: item.posterUrl,
      status: 'queued',
      downloadedBytes: 0,
      totalBytes,
      speedBytesPerSec: 0,
      isMultiPart,
      parts: orderedParts,
      chatId: item.chatId,
      messageId: item.messageId,
      fileId: item.fileId,
      createdAt: Date.now()
    };

    this.items = [dl, ...this.items.filter((d) => d.id !== id)];
    this.pausedOrCancelled.delete(id);
    this.logger.log('Download', `Queued "${dl.title}" (${isMultiPart ? `${orderedParts?.length} parts combined` : 'single'})`);
    this.emitUpdate();
    this.processQueue();
    return dl;
  }

  enqueueBatch(items: MediaItem[]): DownloadItem[] {
    const queued: DownloadItem[] = [];
    for (const item of items) {
      const added = this.enqueueMediaItem(item, { mode: 'combine' });
      if (added) queued.push(added);
    }
    return queued;
  }

  pause(id: string): void {
    this.pausedOrCancelled.add(id);
    const item = this.items.find((d) => d.id === id);
    if (item && (item.status === 'downloading' || item.status === 'queued')) {
      item.status = 'paused';
      item.speedBytesPerSec = 0;
      this.cancelItemFiles(item);
      this.emitUpdate();
    }
  }

  resume(id: string): void {
    const item = this.items.find((d) => d.id === id);
    if (item && (item.status === 'paused' || item.status === 'failed')) {
      this.pausedOrCancelled.delete(id);
      item.status = 'queued';
      item.error = undefined;
      this.emitUpdate();
      this.processQueue();
    }
  }

  private cancelItemFiles(item: DownloadItem): void {
    if (item.isMultiPart && item.parts) {
      for (const p of item.parts) {
        if (p.fileId) void this.tdlib.cancelDownloadFile(p.fileId);
      }
    } else if (item.fileId) {
      void this.tdlib.cancelDownloadFile(item.fileId);
    }
  }

  remove(id: string, deleteFile = false): void {
    this.pausedOrCancelled.add(id);
    const item = this.items.find((d) => d.id === id);
    if (item) {
      this.cancelItemFiles(item);
      if (deleteFile && item.outputPath && fs.existsSync(item.outputPath)) {
        try {
          fs.unlinkSync(item.outputPath);
        } catch {
          // Ignore delete errors
        }
      }
    }
    this.items = this.items.filter((d) => d.id !== id);
    this.emitUpdate();
  }

  clearAll(): void {
    for (const it of this.items) {
      this.pausedOrCancelled.add(it.id);
      this.cancelItemFiles(it);
    }
    this.items = [];
    this.emitUpdate();
  }

  private processQueue(): void {
    const max = Math.max(1, this.store.getSettings().maxConcurrentDownloads || 2);
    while (this.activeIds.size < max) {
      const next = this.items.find((d) => d.status === 'queued');
      if (!next) break;
      this.activeIds.add(next.id);
      void this.runDownload(next).finally(() => {
        this.activeIds.delete(next.id);
        this.processQueue();
      });
    }
  }

  private async runDownload(item: DownloadItem): Promise<void> {
    item.status = 'downloading';
    item.error = undefined;
    this.emitUpdate();

    try {
      if (item.isMultiPart && item.parts && item.parts.length > 0) {
        const partPaths: string[] = [];
        let completedBytes = 0;

        for (const part of item.parts) {
          if (this.pausedOrCancelled.has(item.id)) return;
          const localPath = await this.downloadSinglePart(item, part, completedBytes);
          if (!localPath) return;
          partPaths.push(localPath);
          completedBytes += part.fileSize || 0;
        }

        if (this.pausedOrCancelled.has(item.id)) return;
        item.status = 'combining';
        item.speedBytesPerSec = 0;
        this.emitUpdate();

        await this.combineParts(partPaths, item.outputPath);
        item.status = 'completed';
        item.downloadedBytes = item.totalBytes;
        this.logger.log('Download', `Completed combined file: ${item.outputPath} — purging TDLib part caches`);
        for (const p of item.parts) {
          if (p.fileId) void this.tdlib.deleteFile(p.fileId);
        }
        this.emitUpdate();
      } else if (item.fileId || (item.chatId && item.messageId)) {
        let activeFileId = item.fileId || 0;
        if (!activeFileId && item.chatId && item.messageId) {
          const fresh = await this.tdlib.refreshMessageFile(item.chatId, item.messageId);
          if (fresh) {
            activeFileId = fresh.fileId;
            item.fileId = fresh.fileId;
            if (item.totalBytes <= 0 && fresh.fileSize > 0) item.totalBytes = fresh.fileSize;
          }
        }
        if (!activeFileId) throw new Error('Could not resolve TDLib file ID');

        const part: TelegramVideoPart = {
          messageId: item.messageId || 0,
          chatId: item.chatId || 0,
          fileName: item.fileName,
          fileSize: item.totalBytes,
          duration: 0,
          fileId: activeFileId,
          mimeType: 'application/octet-stream'
        };
        const localPath = await this.downloadSinglePart(item, part, 0);
        if (!localPath || this.pausedOrCancelled.has(item.id)) return;
        fs.mkdirSync(path.dirname(item.outputPath), { recursive: true });
        fs.copyFileSync(localPath, item.outputPath);
        item.status = 'completed';
        item.downloadedBytes = item.totalBytes;
        item.speedBytesPerSec = 0;
        this.logger.log('Download', `Completed: ${item.outputPath} — purging TDLib cache copy`);
        void this.tdlib.deleteFile(activeFileId);
        this.emitUpdate();
      } else {
        throw new Error('Missing TDLib file ID');
      }
    } catch (err) {
      if (this.pausedOrCancelled.has(item.id)) return;
      item.status = 'failed';
      item.speedBytesPerSec = 0;
      item.error = err instanceof Error ? err.message : String(err);
      this.logger.log('Download:ERR', `${item.title}: ${item.error}`);
      this.emitUpdate();
    }
  }

  private async downloadSinglePart(
    item: DownloadItem,
    part: TelegramVideoPart,
    baseBytes: number
  ): Promise<string | null> {
    let lastBytes = 0;
    let lastTime = Date.now();
    let activeFileId = part.fileId;
    if (part.chatId && part.messageId) {
      try {
        await this.tdlib.getFile(activeFileId);
      } catch {
        const fresh = await this.tdlib.refreshMessageFile(part.chatId, part.messageId);
        if (fresh) activeFileId = fresh.fileId;
      }
    }
    await this.tdlib.downloadFileChunk(activeFileId, 0, 0, 16, false);

    while (!this.pausedOrCancelled.has(item.id)) {
      const info = await this.tdlib.getFile(activeFileId);
      const downloaded = info.local?.downloaded_size || 0;
      const now = Date.now();
      const dt = Math.max(0.25, (now - lastTime) / 1000);
      item.speedBytesPerSec = Math.max(0, Math.round((downloaded - lastBytes) / dt));
      item.downloadedBytes = baseBytes + downloaded;
      if (item.totalBytes <= 0 && info.size > 0) item.totalBytes = info.size;
      lastBytes = downloaded;
      lastTime = now;
      this.emitUpdate();

      if (info.local?.is_downloading_completed && info.local.path) {
        return info.local.path;
      }
      await new Promise((r) => setTimeout(r, 700));
    }
    return null;
  }

  private async combineParts(partPaths: string[], outputPath: string): Promise<void> {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const out = fs.createWriteStream(outputPath);
    try {
      for (const p of partPaths) {
        await new Promise<void>((resolve, reject) => {
          const inp = fs.createReadStream(p);
          inp.on('error', reject);
          inp.on('end', resolve);
          inp.pipe(out, { end: false });
        });
      }
    } finally {
      await new Promise<void>((resolve) => out.end(resolve));
    }
  }
}
