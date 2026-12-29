import { TelegramVideoPart } from './types';

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || `teleflix_video_${Date.now()}.mp4`;
}

export function cleanDisplayTitle(name: string): string {
  return name
    .replace(/^(📦|🗄️|📺)\s*/u, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isZipArchiveFilename(fileName: string, mimeType = ''): boolean {
  const lower = fileName.toLowerCase();
  return (
    mimeType === 'application/zip' ||
    mimeType === 'application/x-zip-compressed' ||
    lower.endsWith('.zip') ||
    /\.zip\.\d{3}$/.test(lower) ||
    lower.endsWith('.rar') ||
    /\.part\d+\.rar$/.test(lower)
  );
}

export function extractPartNumber(name: string): number {
  const partMatch =
    name.match(/[._\s-]*(?:part|pt|cd)[._\s-]*(\d{1,4})/i) ||
    name.match(/\((?:part|pt)?\s*(\d{1,4})\)/i) ||
    name.match(/\.z(\d{2,3})$/i) ||
    name.match(/\.(\d{1,4})$/);
  return partMatch ? parseInt(partMatch[1], 10) : 0;
}

export function extractBaseNameForGrouping(fileName: string): string {
  return fileName
    .replace(/[._\s-]*(?:part|pt|cd)[._\s-]*\d{1,4}(?=\.[^.]+$|$)/i, '')
    .replace(/\((?:part|pt)?\s*\d{1,4}\)/i, '')
    .replace(/\.z\d{2,3}$/i, '')
    .replace(/\.\d{3,4}$/, '')
    .replace(/\.(mkv|mp4|avi|webm|mov|zip|rar|7z|ts)$/i, '')
    .trim();
}

export function groupTelegramVideos(
  videos: TelegramVideoPart[]
): Array<{ isGroup: boolean; baseName: string; parts: TelegramVideoPart[] }> {
  const byBase = new Map<string, TelegramVideoPart[]>();
  const order: string[] = [];

  for (const v of videos) {
    const partNum = extractPartNumber(v.fileName);
    const key = partNum > 0 ? extractBaseNameForGrouping(v.fileName).toLowerCase() : `__single_${v.chatId}_${v.messageId}`;
    if (!byBase.has(key)) {
      byBase.set(key, []);
      order.push(key);
    }
    byBase.get(key)!.push(v);
  }

  return order.map((key) => {
    const rawParts = byBase.get(key)!;
    const sorted = [...rawParts].sort((a, b) => {
      const pa = extractPartNumber(a.fileName);
      const pb = extractPartNumber(b.fileName);
      if (pa !== pb) return pa - pb;
      if (a.messageId !== b.messageId) return a.messageId - b.messageId;
      return a.fileName.localeCompare(b.fileName);
    });
    const baseName = sorted.length > 1 ? extractBaseNameForGrouping(sorted[0].fileName) || sorted[0].fileName : sorted[0].fileName;
    return { isGroup: sorted.length > 1, baseName, parts: sorted };
  });
}

export function formatMillisToTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
