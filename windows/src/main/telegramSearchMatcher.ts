import { MediaItem, StreamMatch } from './types';

const NOISE_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or'
]);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text: string): string[] {
  return normalize(text)
    .split(' ')
    .filter((t) => t.length >= 2 && !NOISE_WORDS.has(t));
}

export function detectQuality(name: string): string {
  const n = name.toLowerCase();
  if (/2160p|4k|uhd/.test(n)) return '4K UHD';
  if (/1080p|fhd/.test(n)) return '1080p';
  if (/720p|\bhd\b/.test(n)) return '720p';
  if (/480p|\bsd\b/.test(n)) return '480p';
  return 'SD';
}

export function scoreMatch(
  fileName: string,
  title: string,
  year?: string,
  season?: number,
  episode?: number
): number {
  const normFile = normalize(fileName);
  const normTitle = normalize(title);
  if (!normTitle) return 0;

  let score = 0;

  // Title phrase & token overlap
  if (normFile.includes(normTitle)) {
    score += 55;
  } else {
    const tokens = tokenize(title);
    if (tokens.length === 0) return 0;
    const hits = tokens.filter((t) => normFile.includes(t)).length;
    const ratio = hits / tokens.length;
    if (ratio < 0.6) return 0;
    score += Math.round(ratio * 45);
  }

  // Year match
  const cleanYear = year?.match(/\b(19|20)\d{2}\b/)?.[0];
  if (cleanYear && normFile.includes(cleanYear)) {
    score += 18;
  }

  // Episode match (for TV series)
  if (season && episode) {
    const s = String(season);
    const s2 = s.padStart(2, '0');
    const e = String(episode);
    const e2 = e.padStart(2, '0');
    const epRegex = new RegExp(`(?:s0?${s}[\\s._-]*e0?${e}\\b|\\b${s}x0?${e}\\b|s${s2}e${e2})`, 'i');
    if (epRegex.test(fileName)) {
      score += 40;
    } else {
      return 0; // Require episode match when searching a specific episode
    }
  }

  // Quality bonus
  const q = detectQuality(fileName);
  if (q === '4K UHD') score += 12;
  else if (q === '1080p') score += 10;
  else if (q === '720p') score += 6;

  // Codec/source bonus
  if (/bluray|remux|web-?dl/i.test(fileName)) score += 4;
  if (/hevc|x265|10bit/i.test(fileName)) score += 3;

  return score;
}

export function rankStreamMatches(
  candidates: Array<{ item: MediaItem; channelTitle: string }>,
  title: string,
  year?: string,
  season?: number,
  episode?: number
): StreamMatch[] {
  const results: StreamMatch[] = [];
  for (const c of candidates) {
    const name = `${c.item.originalFileName || ''} ${c.item.title} ${c.item.overview || ''}`;
    const score = scoreMatch(name, title, year, season, episode);
    if (score >= 30) {
      results.push({
        item: c.item,
        score,
        quality: detectQuality(name),
        channelTitle: c.channelTitle
      });
    }
  }
  return results.sort((a, b) => b.score - a.score || (b.item.fileSize || 0) - (a.item.fileSize || 0));
}
