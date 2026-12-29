import { MediaItem, StreamMatch } from './types';

/**
 * Exact 1:1 TypeScript port of Android's TelegramSearchMatcher.kt
 */
export const SCORE_THRESHOLD = 55;

const SEP = '[\\s._\\-x+,&:]{0,2}';
const SEP_MID = '[\\s._\\-x+,&:]{0,4}';

const EPISODE_PATTERN = new RegExp(
  `(?<![a-zA-Z0-9])[Ss][e]?(?:ason)?${SEP}(\\d{1,2})${SEP_MID}[Ee][p]?(?:isode)?${SEP}(\\d{1,4})(?!\\d)` +
    `|(?<!\\d)(?!16[xX]9\\b|4[xX]3\\b|9[xX]16\\b|21[xX]9\\b)(\\d{1,2})[xX](\\d{1,4})(?!\\d)` +
    `|(?<![a-zA-Z0-9])[Tt](?:emporada)?${SEP}(\\d{1,2})${SEP_MID}[Cc](?:apitulo|apítulo)?${SEP}(\\d{1,4})(?!\\d)`,
  'i'
);

const EPISODE_ONLY_PATTERN = new RegExp(
  `(?<![a-zA-Z0-9])(?:[Ee][p](?:isode)?${SEP}|[Ee](?=\\d))(\\d{1,4})(?!\\d)` +
    `|(?<![a-zA-Z0-9])[Cc]ap(?:itulo|ítulo)?${SEP}(\\d{1,4})(?!\\d)`,
  'i'
);

const YEAR_PATTERN = /\b(?:19|20)\d{2}\b/g;
const NOISE_REGEX = /[._\-\[\]()'",!?:]/g;
const MULTI_SPACE = /\s+/g;
const SIZE_SUFFIX = /\.(mkv|mp4|avi|mov|wmv|m4v|ts|m2ts)$/i;
const AND_WORD_REGEX = /\band\b/gi;

function stripDiacritics(input: string): string {
  return input.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

export function cleanTitle(title: string): string {
  return stripDiacritics(title.replace(/:/g, '').replace(MULTI_SPACE, ' ').trim());
}

export function normalize(text: string): string {
  return stripDiacritics(text.replace(SIZE_SUFFIX, ''))
    .replace(NOISE_REGEX, ' ')
    .replace(MULTI_SPACE, ' ')
    .trim()
    .toLowerCase();
}

export function detectQuality(name: string): string {
  const n = name.toLowerCase();
  if (/\b(2160p?|216o|4k|uhd|ultrahd)\b/.test(n)) return '4K UHD';
  if (/\b(1080[pi]?|1o8o|108o|1o80|fhd)\b/.test(n)) return '1080p';
  if (/\b(720p?|72o)\b/.test(n)) return '720p';
  if (/\b(480p?|48o)\b/.test(n)) return '480p';
  if (/\b(360p?|36o)\b/.test(n)) return '360p';
  if (/\b(cam|camrip|hdcam|hdts|telesync)\b/.test(n)) return 'CAM';
  if (/\b(dvdscr|screener|scr)\b/.test(n)) return 'SCR';
  return 'HD';
}

export function extractSeasonEpisode(text: string): [number, number] | null {
  for (const candidate of [text, normalize(text)]) {
    const m = EPISODE_PATTERN.exec(candidate);
    if (m) {
      const s = m[1] || m[3] || m[5];
      const e = m[2] || m[4] || m[6];
      if (s && e) {
        return [parseInt(s, 10), parseInt(e, 10)];
      }
    }
  }
  return null;
}

export function extractEpisodeOnly(text: string): number | null {
  for (const candidate of [text, normalize(text)]) {
    const m = EPISODE_ONLY_PATTERN.exec(candidate);
    if (m) {
      const e = m[1] || m[2];
      if (e) return parseInt(e, 10);
    }
  }
  return null;
}

export function extractYears(text: string): number[] {
  const matches = text.match(YEAR_PATTERN);
  return matches ? matches.map((y) => parseInt(y, 10)) : [];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scoreMatch(
  fileName: string,
  caption: string,
  title: string,
  year?: number,
  season?: number,
  episode?: number
): number {
  const combined = `${fileName} ${caption}`;
  const normalizedCombined = normalize(combined);
  const normalizedTitle = normalize(title);
  if (!normalizedTitle) return 0;

  let titleMatched =
    normalizedTitle.length <= 3
      ? new RegExp(`\\b${escapeRegExp(normalizedTitle)}\\b`).test(normalizedCombined)
      : normalizedCombined.includes(normalizedTitle);

  if (!titleMatched) {
    const titleWords = normalizedTitle.split(' ').filter(Boolean);
    const combinedSet = new Set(normalizedCombined.split(' ').filter(Boolean));
    if (titleWords.length > 0 && titleWords.every((w) => combinedSet.has(w))) {
      titleMatched = true;
    }
  }

  if (!titleMatched) return 0;

  let score = 60;

  if (year) {
    const fileYears = extractYears(combined);
    if (fileYears.includes(year)) score += 20;
    else if (fileYears.some((y) => Math.abs(y - year) === 1)) score += 5;
    else if (fileYears.length === 0) score += 5;
    else score -= 10;
  }

  if (season != null && episode != null) {
    const seFile = extractSeasonEpisode(fileName);
    const seCap = extractSeasonEpisode(caption);
    const rightSe =
      (seFile && seFile[0] === season && seFile[1] === episode) ||
      (seCap && seCap[0] === season && seCap[1] === episode);

    if (rightSe) {
      score += 20;
    } else if (seFile || seCap) {
      return 0;
    } else if (season === 1) {
      const epFile = extractEpisodeOnly(fileName);
      const epCap = extractEpisodeOnly(caption);
      if (epFile === episode || epCap === episode) {
        score += 20;
      } else if (epFile != null || epCap != null) {
        return 0;
      } else {
        score -= 10;
      }
    } else {
      score -= 10;
    }
  } else {
    if (EPISODE_PATTERN.test(combined) || EPISODE_PATTERN.test(normalizedCombined)) {
      score -= 20;
    }
  }

  return Math.max(0, Math.min(100, score));
}

export function buildMovieQueries(title: string, year?: number): string[] {
  const primary = cleanTitle(title);
  const queries: string[] = [];
  if (year) queries.push(`${primary} ${year}`);
  queries.push(primary);
  if (primary.includes('&')) {
    queries.push(primary.replace(/&/g, 'and').replace(MULTI_SPACE, ' ').trim());
    queries.push(primary.replace(/&/g, ' ').replace(MULTI_SPACE, ' ').trim());
  } else if (AND_WORD_REGEX.test(primary)) {
    queries.push(primary.replace(AND_WORD_REGEX, '&'));
  }
  const seen = new Set<string>();
  return queries.filter((q) => {
    const k = q.toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function buildSeriesQueries(title: string, season: number, episode: number): string[] {
  const base = cleanTitle(title);
  const s = String(season);
  const e = String(episode);
  const s2 = s.padStart(2, '0');
  const e2 = e.padStart(2, '0');
  const raw = [
    `${base} s${s2}e${e2}`,
    `${base} s${s}e${e}`,
    `${base} s${s2} e${e2}`,
    `${base} ${s}x${e2}`,
    `${base} season ${s} episode ${e}`,
    base
  ];
  const seen = new Set<string>();
  return raw
    .map((q) => q.toLowerCase())
    .filter((q) => {
      if (!q || seen.has(q)) return false;
      seen.add(q);
      return true;
    });
}

export function rankStreamMatches(
  candidates: Array<{ item: MediaItem; channelTitle: string }>,
  title: string,
  yearStr?: string,
  season?: number,
  episode?: number
): StreamMatch[] {
  const year = yearStr?.match(/\b(19|20)\d{2}\b/)?.[0];
  const yearNum = year ? parseInt(year, 10) : undefined;
  const seen = new Set<string>();
  const results: StreamMatch[] = [];

  for (const c of candidates) {
    if (seen.has(c.item.id)) continue;
    const score = scoreMatch(
      c.item.originalFileName || c.item.title,
      c.item.overview || '',
      title,
      yearNum,
      season,
      episode
    );
    if (score >= SCORE_THRESHOLD) {
      seen.add(c.item.id);
      results.push({
        item: c.item,
        score,
        quality: detectQuality(`${c.item.originalFileName || ''} ${c.item.title}`),
        channelTitle: c.channelTitle
      });
    }
  }

  return results.sort((a, b) => b.score - a.score || (b.item.fileSize || 0) - (a.item.fileSize || 0));
}
