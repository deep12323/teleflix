import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import { TdlibService } from './tdlibService';
import { TelegramVideoPart } from './types';
import { TeleflixLogger } from './logger';

const CHUNK_SIZE = 512 * 1024; // 512 KB per socket chunk (matches Android TelegramStreamingProxy)
const DOWNLOAD_PRIORITY = 32; // Max TDLib priority (single lane avoids priority 16 vs 32 preemption)
const IDLE_CANCEL_GRACE_MS = 5000; // 5s grace period after last active stream closes (matches Android)

interface ZipStoreEntry {
  dataOffset: number;
  uncompressedSize: number;
  name: string;
}

export class StreamingProxy {
  private server: http.Server | null = null;
  private port = 0;
  private authToken = crypto.randomBytes(16).toString('hex');
  private prefetchMb = 32;
  private thumbInFlight = new Map<number, Promise<string | null>>();
  private fileLocks = new Map<number, Promise<unknown>>();
  private lastPrefetchOffset = new Map<number, number>();
  private activeDownloadEnd = new Map<number, number>();
  private activeStreamCount = new Map<number, number>();
  private cancelTimers = new Map<number, NodeJS.Timeout>();
  private zipMethodCache = new Map<number, number>();
  private zipEntryCache = new Map<string, ZipStoreEntry | null>();
  private fileSizeCache = new Map<number, number>();
  private lastStreamedFileIds = new Set<number>();
  private isFileActiveDownload?: (fileId: number) => boolean;
  private reqSeq = 0;

  constructor(private tdlib: TdlibService, private logger: TeleflixLogger) {}

  setActiveDownloadChecker(fn: (fileId: number) => boolean): void {
    this.isFileActiveDownload = fn;
  }

  private trackStreamedFiles(fileIds: number[]): void {
    const incoming = new Set(fileIds.filter((id) => id > 0));
    if (incoming.size === 0) return;
    // Match Android TelegramStreamingProxy: when switching to a new file, cancel & delete previous streamed files
    for (const prev of [...this.lastStreamedFileIds]) {
      if (incoming.has(prev)) continue;
      this.lastStreamedFileIds.delete(prev);
      this.activeDownloadEnd.delete(prev);
      this.lastPrefetchOffset.delete(prev);
      this.fileSizeCache.delete(prev);
      for (const k of this.zipEntryCache.keys()) {
        if (k.startsWith(`${prev}_`)) this.zipEntryCache.delete(k);
      }
      const t = this.cancelTimers.get(prev);
      if (t) {
        clearTimeout(t);
        this.cancelTimers.delete(prev);
      }
      if (this.isFileActiveDownload?.(prev)) continue;
      this.logger.log('TelegramProxy', `New file requested — cancelling & deleting previous fileId=${prev}`);
      void this.tdlib.deleteFile(prev);
    }
    for (const id of incoming) {
      this.lastStreamedFileIds.add(id);
      const t = this.cancelTimers.get(id);
      if (t) {
        clearTimeout(t);
        this.cancelTimers.delete(id);
      }
    }
  }

  private beginActiveStream(fileIds: number[]): void {
    for (const fid of fileIds) {
      if (!fid) continue;
      const t = this.cancelTimers.get(fid);
      if (t) {
        clearTimeout(t);
        this.cancelTimers.delete(fid);
      }
      this.activeStreamCount.set(fid, (this.activeStreamCount.get(fid) || 0) + 1);
    }
  }

  private endActiveStream(fileIds: number[]): void {
    for (const fid of fileIds) {
      if (!fid) continue;
      const next = Math.max(0, (this.activeStreamCount.get(fid) || 1) - 1);
      this.activeStreamCount.set(fid, next);
      if (next === 0 && !this.isFileActiveDownload?.(fid)) {
        const existing = this.cancelTimers.get(fid);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(() => {
          this.cancelTimers.delete(fid);
          if ((this.activeStreamCount.get(fid) || 0) === 0 && !this.isFileActiveDownload?.(fid)) {
            this.logger.log('TelegramProxy', `No active streams for fileId=${fid} after 5s grace period — cancelling TDLib download`);
            void this.tdlib.cancelDownloadFile(fid);
          }
        }, IDLE_CANCEL_GRACE_MS);
        this.cancelTimers.set(fid, timer);
      }
    }
  }

  setChunkSizeMb(mb: number): void {
    const val = Number(mb);
    this.prefetchMb = !val || val <= 0 ? 32 : val;
    const label = this.prefetchMb >= 102400 ? 'Full Buffer' : `${this.prefetchMb} MB`;
    this.logger.log('Proxy', `Pre-fetch RAM buffer set to ${label}`);
  }

  private withFileLock<T>(fileId: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.fileLocks.get(fileId) || Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.fileLocks.set(
      fileId,
      next.finally(() => {
        if (this.fileLocks.get(fileId) === next) {
          this.fileLocks.delete(fileId);
        }
      })
    );
    return next;
  }

  private getThumbnailLocalPath(fileId: number): Promise<string | null> {
    const existing = this.thumbInFlight.get(fileId);
    if (existing) return existing;
    const p = this.withFileLock(fileId, async () => {
      try {
        const file = await this.tdlib.downloadFileChunk(fileId, 0, 0, 16, true);
        const lp = file.local?.path;
        return lp && fs.existsSync(lp) ? lp : null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Canceled by another downloadFile')) {
          const info = await this.tdlib.getFile(fileId).catch(() => null);
          const lp = info?.local?.path;
          return lp && fs.existsSync(lp) ? lp : null;
        }
        return null;
      }
    }).finally(() => {
      this.thumbInFlight.delete(fileId);
    });
    this.thumbInFlight.set(fileId, p);
    return p;
  }

  async start(): Promise<number> {
    if (this.server && this.port > 0) return this.port;

    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
          this.server = srv;
          this.logger.log('Proxy', `Listening on http://127.0.0.1:${this.port}`);
          resolve(this.port);
        } else {
          reject(new Error('Failed to bind local streaming proxy'));
        }
      });
    });
  }

  stop(): void {
    for (const t of this.cancelTimers.values()) clearTimeout(t);
    this.cancelTimers.clear();
    for (const fid of [...this.lastStreamedFileIds]) {
      if (!this.isFileActiveDownload?.(fid)) {
        void this.tdlib.deleteFile(fid);
      }
    }
    this.lastStreamedFileIds.clear();
    this.activeDownloadEnd.clear();
    this.activeStreamCount.clear();
    this.zipEntryCache.clear();
    this.fileSizeCache.clear();
    if (this.server) {
      this.server.close();
      this.server = null;
      this.port = 0;
    }
  }

  getFileUrl(fileId: number, fileName: string, expectedSize = 0): string {
    const encoded = encodeURIComponent(fileName || 'video.mp4');
    return `http://127.0.0.1:${this.port}/file/${fileId}/${encoded}?token=${this.authToken}&size=${expectedSize}`;
  }

  getMergedUrl(parts: TelegramVideoPart[], baseName: string): string {
    const ids = parts.map((p) => p.fileId).join(',');
    const sizes = parts.map((p) => p.fileSize || 0).join(',');
    const encoded = encodeURIComponent(baseName || 'merged.mkv');
    return `http://127.0.0.1:${this.port}/merged/${ids}/${encoded}?token=${this.authToken}&sizes=${sizes}`;
  }

  getZipUrl(fileId: number, fileName: string, expectedSize = 0): string {
    const encoded = encodeURIComponent(fileName || 'video.zip');
    return `http://127.0.0.1:${this.port}/zip/${fileId}/${encoded}?token=${this.authToken}&size=${expectedSize}`;
  }

  getThumbnailUrl(fileId: number): string {
    return `http://127.0.0.1:${this.port}/thumbnail/${fileId}?token=${this.authToken}`;
  }

  getMessageThumbnailUrl(chatId: number, messageId: number): string {
    return `http://127.0.0.1:${this.port}/thumb/${chatId}/${messageId}?token=${this.authToken}`;
  }

  refreshUrl(url?: string): string {
    if (!url || !this.port) return url || '';
    if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('http://localhost:')) return url;
    let refreshed = url.replace(/http:\/\/(127\.0\.0\.1|localhost):\d+/, `http://127.0.0.1:${this.port}`);
    if (refreshed.includes('token=')) {
      refreshed = refreshed.replace(/token=[^&]+/, `token=${this.authToken}`);
    } else {
      refreshed += `${refreshed.includes('?') ? '&' : '?'}token=${this.authToken}`;
    }
    return refreshed;
  }

  private parseRange(rangeHeader: string | undefined, totalSize: number): { start: number; end: number; isPartial: boolean } {
    let start = 0;
    let end = totalSize - 1;
    let isPartial = false;
    if (rangeHeader) {
      const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
      if (match) {
        isPartial = true;
        start = match[1] ? parseInt(match[1], 10) : 0;
        end = match[2] ? parseInt(match[2], 10) : totalSize - 1;
      }
    }
    if (start >= totalSize) start = 0;
    if (end >= totalSize) end = totalSize - 1;
    return { start, end, isPartial };
  }

  private triggerLookaheadPrefetch(fileId: number, offset: number): void {
    const safeLimit = this.prefetchMb >= 102400 ? 0 : Math.max(CHUNK_SIZE, this.prefetchMb * 1024 * 1024);
    const currentEnd = this.activeDownloadEnd.get(fileId) ?? -1;
    const last = this.lastPrefetchOffset.get(fileId) ?? -1;
    // Match Android TelegramStreamingProxy: only extend look-ahead window when near end of current window or on seek jump
    const isSeekJump = last >= 0 && (offset < last || offset - last > Math.max(CHUNK_SIZE * 4, safeLimit > 0 ? safeLimit / 2 : 0));
    const nearWindowEnd = currentEnd < 0 || (safeLimit > 0 && offset >= currentEnd - Math.max(CHUNK_SIZE, safeLimit / 4));
    if (!isSeekJump && !nearWindowEnd) {
      return;
    }
    this.lastPrefetchOffset.set(fileId, offset);
    this.activeDownloadEnd.set(fileId, safeLimit > 0 ? offset + safeLimit : Number.MAX_SAFE_INTEGER);
    void this.tdlib.downloadFileChunk(fileId, offset, safeLimit, DOWNLOAD_PRIORITY, false).catch(() => undefined);
  }

  private async readTdChunk(fileId: number, offset: number, length: number): Promise<Buffer | null> {
    this.triggerLookaheadPrefetch(fileId, offset);
    return this.withFileLock(fileId, async () => {
      let updated;
      try {
        updated = await this.tdlib.downloadFileChunk(fileId, offset, length, DOWNLOAD_PRIORITY, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Canceled by another downloadFile') || msg.includes('File download has failed')) {
          // Benign preemption or cancel on player exit; retry once quietly
          await new Promise((r) => setTimeout(r, 120));
          try {
            updated = await this.tdlib.downloadFileChunk(fileId, offset, length, DOWNLOAD_PRIORITY, true);
          } catch {
            return null;
          }
        } else {
          throw err;
        }
      }
      const localPath = updated?.local?.path;
      if (!localPath || !fs.existsSync(localPath)) return null;
      const fd = fs.openSync(localPath, 'r');
      try {
        const buf = Buffer.allocUnsafe(length);
        const bytesRead = fs.readSync(fd, buf, 0, length, offset);
        if (bytesRead <= 0) return null;
        return bytesRead === length ? buf : buf.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    });
  }

  async probeZipCompression(fileId: number, totalSize = 0): Promise<number> {
    if (!fileId) return -1;
    const cached = this.zipMethodCache.get(fileId);
    if (cached !== undefined) return cached;
    try {
      const info = totalSize > 0 ? { size: totalSize, expected_size: totalSize } : await this.tdlib.getFile(fileId);
      const sz = info.size || info.expected_size || 0;
      const header = await this.readTdChunk(fileId, 0, Math.min(4096, Math.max(64, sz)));
      if (!header || header.length < 30) return -1;
      let lhOffset = -1;
      const firstSig = header.readUInt32LE(0);
      if (firstSig === 0x04034b50) lhOffset = 0;
      else if (firstSig === 0x08074b50 && header.length >= 34 && header.readUInt32LE(4) === 0x04034b50) lhOffset = 4;
      if (lhOffset < 0) return -1;
      const method = header.readUInt16LE(lhOffset + 8);
      this.zipMethodCache.set(fileId, method);
      this.logger.log('Proxy:ZIP', `probeZipCompression fileId=${fileId} method=${method}`);
      return method;
    } catch {
      return -1;
    }
  }

  private async getCachedFileSize(fileId: number, sizeHint = 0): Promise<number> {
    if (sizeHint > 0) {
      this.fileSizeCache.set(fileId, sizeHint);
      return sizeHint;
    }
    const cached = this.fileSizeCache.get(fileId);
    if (cached && cached > 0) return cached;
    const info = await this.tdlib.getFile(fileId);
    const sz = info.size || info.expected_size || 0;
    if (sz > 0) this.fileSizeCache.set(fileId, sz);
    return sz;
  }

  private async findFirstZipStoreVideo(fileId: number, totalSize: number): Promise<ZipStoreEntry | null> {
    const cacheKey = `${fileId}_${totalSize}`;
    if (this.zipEntryCache.has(cacheKey)) {
      return this.zipEntryCache.get(cacheKey) || null;
    }
    const header = await this.readTdChunk(fileId, 0, Math.min(4096, totalSize));
    if (!header || header.length < 30) return null;

    // 1. Standard ZIP Local File Header (PK\x03\x04)
    let lhOffset = 0;
    const firstSig = header.readUInt32LE(0);
    if (firstSig === 0x08074b50 && header.length >= 34 && header.readUInt32LE(4) === 0x04034b50) {
      // 2. Split ZIP Span Marker (PK\x07\x08) followed by Local Header (PK\x03\x04)
      lhOffset = 4;
    } else if (firstSig !== 0x04034b50) {
      return null;
    }

    const method = header.readUInt16LE(lhOffset + 8);
    if (method !== 0) {
      this.logger.log('Proxy:ZIP', `Unsupported zip compression method=${method} (only STORE=0 streams directly)`);
      return null;
    }
    const rawUncompressed = header.readUInt32LE(lhOffset + 22);
    const nameLen = header.readUInt16LE(lhOffset + 26);
    const extraLen = header.readUInt16LE(lhOffset + 28);
    const name = header.subarray(lhOffset + 30, lhOffset + 30 + nameLen).toString('utf-8');
    const dataOffset = lhOffset + 30 + nameLen + extraLen;

    // Handle ZIP64 (0xFFFFFFFF) or data-descriptor (0) sizes cleanly
    let uncompressedSize = rawUncompressed;
    if (uncompressedSize === 0xffffffff && extraLen >= 12 && header.length >= lhOffset + 30 + nameLen + extraLen) {
      const extra = header.subarray(lhOffset + 30 + nameLen, lhOffset + 30 + nameLen + extraLen);
      let ep = 0;
      while (ep + 4 <= extra.length) {
        const tag = extra.readUInt16LE(ep);
        const sz = extra.readUInt16LE(ep + 2);
        if (tag === 0x0001 && sz >= 8 && ep + 4 + 8 <= extra.length) {
          uncompressedSize = Number(extra.readBigUInt64LE(ep + 4));
          break;
        }
        ep += 4 + sz;
      }
    }
    if (!uncompressedSize || uncompressedSize === 0xffffffff) {
      uncompressedSize = Math.max(0, totalSize - dataOffset);
    }

    this.logger.log('Proxy:ZIP', `STORE streamable entry "${name}" offset=${dataOffset} size=${uncompressedSize}`);
    const entry: ZipStoreEntry = { dataOffset, uncompressedSize, name };
    this.zipEntryCache.set(`${fileId}_${totalSize}`, entry);
    return entry;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${this.port}`);
      if (urlObj.searchParams.get('token') !== this.authToken) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const parts = urlObj.pathname.split('/');
      const route = parts[1];
      if (route !== 'thumbnail' && route !== 'thumb') {
        this.logger.log('TelegramProxy', `HTTP ${req.method || 'GET'} ${urlObj.pathname} | Range: ${req.headers.range || 'full'}`);
      }

      if (route === 'thumb') {
        const chatId = Number(parts[2] || '0');
        const messageId = Number(parts[3] || '0');
        if (!chatId || !messageId) {
          res.writeHead(400);
          res.end('Invalid thumb ID');
          return;
        }
        const freshThumbId = await this.tdlib.getFreshThumbnailFileId(chatId, messageId);
        if (!freshThumbId) {
          res.writeHead(404);
          res.end('Thumbnail unavailable');
          return;
        }
        const localPath = await this.getThumbnailLocalPath(freshThumbId);
        if (!localPath) {
          res.writeHead(404);
          res.end('Thumbnail unavailable');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
        fs.createReadStream(localPath).pipe(res);
        return;
      }

      if (route === 'thumbnail') {
        const fileId = parseInt(parts[2] || '0', 10);
        if (!fileId) {
          res.writeHead(400);
          res.end('Invalid thumbnail ID');
          return;
        }
        const localPath = await this.getThumbnailLocalPath(fileId);
        if (!localPath) {
          res.writeHead(404);
          res.end('Thumbnail unavailable');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
        fs.createReadStream(localPath).pipe(res);
        return;
      }

      if (route === 'file') {
        const fileId = parseInt(parts[2] || '0', 10);
        const sizeHint = parseInt(urlObj.searchParams.get('size') || '0', 10);
        const totalSize = await this.getCachedFileSize(fileId, sizeHint);
        if (!fileId || totalSize <= 0) {
          res.writeHead(404);
          res.end('File unavailable');
          return;
        }
        this.trackStreamedFiles([fileId]);
        await this.streamByteRange(req, res, fileId, 0, totalSize);
        return;
      }

      if (route === 'zip') {
        const fileId = parseInt(parts[2] || '0', 10);
        const sizeHint = parseInt(urlObj.searchParams.get('size') || '0', 10);
        const totalSize = await this.getCachedFileSize(fileId, sizeHint);
        if (!fileId || totalSize <= 0) {
          res.writeHead(404);
          res.end('Archive unavailable');
          return;
        }
        this.trackStreamedFiles([fileId]);
        const entry = await this.findFirstZipStoreVideo(fileId, totalSize);
        if (entry) {
          await this.streamByteRange(req, res, fileId, entry.dataOffset, entry.uncompressedSize);
        } else {
          await this.streamByteRange(req, res, fileId, 0, totalSize);
        }
        return;
      }

      if (route === 'merged') {
        const fileIds = (parts[2] || '').split(',').map((s) => parseInt(s, 10)).filter((n) => n > 0);
        const sizeHints = (urlObj.searchParams.get('sizes') || '').split(',').map((s) => parseInt(s, 10) || 0);
        if (fileIds.length === 0) {
          res.writeHead(400);
          res.end('No merged parts');
          return;
        }
        this.trackStreamedFiles(fileIds);

        const segments: Array<{ fileId: number; start: number; size: number }> = [];
        let running = 0;
        for (let i = 0; i < fileIds.length; i++) {
          let sz = sizeHints[i] || 0;
          if (sz <= 0) {
            const info = await this.tdlib.getFile(fileIds[i]);
            sz = info.size || info.expected_size || 0;
          }
          if (sz > 0) {
            segments.push({ fileId: fileIds[i], start: running, size: sz });
            running += sz;
          }
        }
        if (running <= 0) {
          res.writeHead(404);
          res.end('Merged size unavailable');
          return;
        }

        const totalMerged = running;
        // Auto-detect uncompressed ZIP header (single or split span PK\x07\x08 + PK\x03\x04) at start of part 1
        let baseOffset = 0;
        let virtualSize = totalMerged;
        const zipEntry = await this.findFirstZipStoreVideo(segments[0].fileId, totalMerged);
        if (zipEntry) {
          baseOffset = zipEntry.dataOffset;
          virtualSize = Math.min(zipEntry.uncompressedSize, Math.max(0, totalMerged - baseOffset));
        }

        const { start, end, isPartial } = this.parseRange(req.headers.range, virtualSize);
        const reqId = ++this.reqSeq;
        const startMs = Date.now();
        let bytesServed = 0;
        let chunksFetched = 0;
        let exitReason = 'eof';
        this.logger.log(
          'TelegramProxy',
          `Stream START id=merged(${fileIds.length}) range=${req.headers.range || 'full'} reqId=${reqId} prefetchMb=${this.prefetchMb}`
        );

        res.writeHead(isPartial ? 206 : 200, {
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/octet-stream',
          'Content-Length': end - start + 1,
          ...(isPartial ? { 'Content-Range': `bytes ${start}-${end}/${virtualSize}` } : {})
        });

        let clientClosed = false;
        req.on('close', () => {
          clientClosed = true;
        });

        let cursor = start;
        this.beginActiveStream(fileIds);
        try {
          while (cursor <= end && !clientClosed) {
            const absPos = baseOffset + cursor;
            const seg = segments.find((s) => absPos >= s.start && absPos < s.start + s.size);
            if (!seg) {
              exitReason = 'segment_missing';
              break;
            }
            const localOffset = absPos - seg.start;
            const segRemaining = seg.size - localOffset;
            const toRead = Math.min(CHUNK_SIZE, end - cursor + 1, segRemaining);
            const buf = await this.readTdChunk(seg.fileId, localOffset, toRead);
            if (!buf) {
              exitReason = 'chunk_null';
              break;
            }
            chunksFetched++;
            if (!res.write(buf)) {
              await new Promise<void>((r) => res.once('drain', r));
            }
            cursor += buf.length;
            bytesServed += buf.length;
          }
          if (clientClosed && cursor <= end) exitReason = 'client_closed';
        } finally {
          this.endActiveStream(fileIds);
          const durationMs = Math.max(1, Date.now() - startMs);
          const avgKbps = Math.round((bytesServed * 8) / durationMs);
          const mb = (bytesServed / 1048576).toFixed(2);
          this.logger.log(
            'TelegramProxy',
            `Stream END id=merged(${fileIds.length}) reqId=${reqId} bytesServed=${bytesServed} (${mb} MB) durationMs=${durationMs} chunksFetched=${chunksFetched} avgKbps=${avgKbps} reason=${exitReason}`
          );
          if (!res.writableEnded) res.end();
        }
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('Canceled by another downloadFile') && !msg.includes('File download has failed')) {
        this.logger.log('Proxy:ERR', msg, true);
      }
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end('Streaming error');
    }
  }

  private async streamByteRange(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    fileId: number,
    baseOffset: number,
    virtualSize: number
  ): Promise<void> {
    const { start, end, isPartial } = this.parseRange(req.headers.range, virtualSize);
    const reqId = ++this.reqSeq;
    const startMs = Date.now();
    let bytesServed = 0;
    let chunksFetched = 0;
    let exitReason = 'eof';
    this.logger.log(
      'TelegramProxy',
      `Stream START id=${fileId} range=${req.headers.range || 'full'} reqId=${reqId} prefetchMb=${this.prefetchMb}`
    );

    res.writeHead(isPartial ? 206 : 200, {
      'Accept-Ranges': 'bytes',
      'Content-Type': 'application/octet-stream',
      'Content-Length': end - start + 1,
      ...(isPartial ? { 'Content-Range': `bytes ${start}-${end}/${virtualSize}` } : {})
    });

    let clientClosed = false;
    req.on('close', () => {
      clientClosed = true;
    });

    let cursor = start;
    this.beginActiveStream([fileId]);
    try {
      while (cursor <= end && !clientClosed) {
        const toRead = Math.min(CHUNK_SIZE, end - cursor + 1);
        const buf = await this.readTdChunk(fileId, baseOffset + cursor, toRead);
        if (!buf) {
          exitReason = 'chunk_null';
          break;
        }
        chunksFetched++;
        if (!res.write(buf)) {
          await new Promise<void>((r) => res.once('drain', r));
        }
        cursor += buf.length;
        bytesServed += buf.length;
      }
      if (clientClosed && cursor <= end) exitReason = 'client_closed';
    } finally {
      this.endActiveStream([fileId]);
      const durationMs = Math.max(1, Date.now() - startMs);
      const avgKbps = Math.round((bytesServed * 8) / durationMs);
      const mb = (bytesServed / 1048576).toFixed(2);
      this.logger.log(
        'TelegramProxy',
        `Stream END id=${fileId} reqId=${reqId} bytesServed=${bytesServed} (${mb} MB) durationMs=${durationMs} chunksFetched=${chunksFetched} avgKbps=${avgKbps} reason=${exitReason}`
      );
      if (!res.writableEnded) res.end();
    }
  }
}
