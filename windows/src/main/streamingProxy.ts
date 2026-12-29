import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import { TdlibService } from './tdlibService';
import { TelegramVideoPart } from './types';
import { TeleflixLogger } from './logger';

const CHUNK_SIZE = 1024 * 1024; // 1 MB streaming chunks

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

  constructor(private tdlib: TdlibService, private logger: TeleflixLogger) {}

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
    const last = this.lastPrefetchOffset.get(fileId) ?? -1;
    // Only refresh prefetch window if player jumped or moved far enough
    if (last >= 0 && offset >= last && offset - last < Math.max(4 * 1024 * 1024, (this.prefetchMb * 1024 * 1024) / 3)) {
      return;
    }
    this.lastPrefetchOffset.set(fileId, offset);
    const limit = this.prefetchMb >= 102400 ? 0 : Math.max(CHUNK_SIZE, this.prefetchMb * 1024 * 1024);
    void this.tdlib.downloadFileChunk(fileId, offset, limit, 16, false).catch(() => undefined);
  }

  private async readTdChunk(fileId: number, offset: number, length: number): Promise<Buffer | null> {
    this.triggerLookaheadPrefetch(fileId, offset);
    return this.withFileLock(fileId, async () => {
      let updated;
      try {
        updated = await this.tdlib.downloadFileChunk(fileId, offset, length, 32, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Canceled by another downloadFile') || msg.includes('File download has failed')) {
          // Benign preemption or cancel on player exit; retry once quietly
          await new Promise((r) => setTimeout(r, 120));
          try {
            updated = await this.tdlib.downloadFileChunk(fileId, offset, length, 32, true);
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

  private async findFirstZipStoreVideo(fileId: number, totalSize: number): Promise<ZipStoreEntry | null> {
    // Read local file header at offset 0 (supports uncompressed/STORE method 0 video zips)
    const header = await this.readTdChunk(fileId, 0, Math.min(4096, totalSize));
    if (!header || header.length < 30) return null;
    const sig = header.readUInt32LE(0);
    if (sig !== 0x04034b50) return null; // PK\x03\x04
    const method = header.readUInt16LE(8);
    if (method !== 0) {
      this.logger.log('Proxy:ZIP', `Unsupported zip compression method=${method} (only STORE=0 streams directly)`);
      return null;
    }
    const uncompressedSize = header.readUInt32LE(22);
    const nameLen = header.readUInt16LE(26);
    const extraLen = header.readUInt16LE(28);
    const name = header.subarray(30, 30 + nameLen).toString('utf-8');
    const dataOffset = 30 + nameLen + extraLen;
    return {
      dataOffset,
      uncompressedSize: uncompressedSize > 0 ? uncompressedSize : Math.max(0, totalSize - dataOffset),
      name
    };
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
        const info = await this.tdlib.getFile(fileId);
        const totalSize = info.size || info.expected_size || sizeHint;
        if (!fileId || totalSize <= 0) {
          res.writeHead(404);
          res.end('File unavailable');
          return;
        }
        await this.streamByteRange(req, res, fileId, 0, totalSize);
        return;
      }

      if (route === 'zip') {
        const fileId = parseInt(parts[2] || '0', 10);
        const sizeHint = parseInt(urlObj.searchParams.get('size') || '0', 10);
        const info = await this.tdlib.getFile(fileId);
        const totalSize = info.size || info.expected_size || sizeHint;
        if (!fileId || totalSize <= 0) {
          res.writeHead(404);
          res.end('Archive unavailable');
          return;
        }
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

        const { start, end, isPartial } = this.parseRange(req.headers.range, running);
        res.writeHead(isPartial ? 206 : 200, {
          'Accept-Ranges': 'bytes',
          'Content-Type': 'application/octet-stream',
          'Content-Length': end - start + 1,
          ...(isPartial ? { 'Content-Range': `bytes ${start}-${end}/${running}` } : {})
        });

        let clientClosed = false;
        req.on('close', () => {
          clientClosed = true;
        });

        let cursor = start;
        while (cursor <= end && !clientClosed) {
          const seg = segments.find((s) => cursor >= s.start && cursor < s.start + s.size);
          if (!seg) break;
          const localOffset = cursor - seg.start;
          const segRemaining = seg.size - localOffset;
          const toRead = Math.min(CHUNK_SIZE, end - cursor + 1, segRemaining);
          const buf = await this.readTdChunk(seg.fileId, localOffset, toRead);
          if (!buf) break;
          if (!res.write(buf)) {
            await new Promise<void>((r) => res.once('drain', r));
          }
          cursor += buf.length;
        }
        if (!res.writableEnded) res.end();
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('Canceled by another downloadFile') && !msg.includes('File download has failed')) {
        this.logger.log('Proxy:ERR', msg);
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
    while (cursor <= end && !clientClosed) {
      const toRead = Math.min(CHUNK_SIZE, end - cursor + 1);
      const buf = await this.readTdChunk(fileId, baseOffset + cursor, toRead);
      if (!buf) break;
      if (!res.write(buf)) {
        await new Promise<void>((r) => res.once('drain', r));
      }
      cursor += buf.length;
    }
    if (!res.writableEnded) res.end();
  }
}
