import { EpisodeItem, MediaItem, SeriesMeta } from './types';

const BASE = 'https://v3-cinemeta.strem.io';

interface CinemetaMeta {
  id: string;
  name?: string;
  title?: string;
  poster?: string;
  background?: string;
  releaseInfo?: string;
  year?: string;
  imdbRating?: string;
  description?: string;
  type?: string;
  genres?: string[];
  videos?: Array<{
    id: string;
    title?: string;
    name?: string;
    season?: number;
    episode?: number;
    overview?: string;
    released?: string;
    thumbnail?: string;
  }>;
}

function mapMeta(m: CinemetaMeta, fallbackType: 'movie' | 'series'): MediaItem {
  return {
    id: m.id,
    title: m.name || m.title || m.id,
    posterUrl: m.poster || '',
    backgroundUrl: m.background || m.poster || '',
    year: m.releaseInfo || m.year || '',
    rating: m.imdbRating || '',
    overview: m.description || '',
    type: m.type === 'series' ? 'series' : fallbackType
  };
}

export async function fetchCinemetaCatalog(
  catalogId: string,
  skip = 0
): Promise<MediaItem[]> {
  const isSeries = catalogId.startsWith('series/');
  const url =
    skip > 0
      ? `${BASE}/catalog/${catalogId}/skip=${skip}.json`
      : `${BASE}/catalog/${catalogId}.json`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Cinemeta HTTP ${res.status}`);
  const data = (await res.json()) as { metas?: CinemetaMeta[] };
  return (data.metas || []).map((m) => mapMeta(m, isSeries ? 'series' : 'movie'));
}

export async function searchCinemeta(query: string): Promise<MediaItem[]> {
  const encoded = encodeURIComponent(query.trim());
  if (!encoded) return [];

  const [moviesRes, seriesRes] = await Promise.allSettled([
    fetch(`${BASE}/catalog/movie/top/search=${encoded}.json`).then((r) => r.json() as Promise<{ metas?: CinemetaMeta[] }>),
    fetch(`${BASE}/catalog/series/top/search=${encoded}.json`).then((r) => r.json() as Promise<{ metas?: CinemetaMeta[] }>)
  ]);

  const results: MediaItem[] = [];
  if (moviesRes.status === 'fulfilled') {
    results.push(...(moviesRes.value.metas || []).slice(0, 20).map((m) => mapMeta(m, 'movie')));
  }
  if (seriesRes.status === 'fulfilled') {
    results.push(...(seriesRes.value.metas || []).slice(0, 20).map((m) => mapMeta(m, 'series')));
  }
  return results;
}

export async function fetchDiscoveryRows(
  mode: 'home' | 'movies' | 'series' = 'home'
): Promise<Array<{ title: string; catalogId: string; items: MediaItem[] }>> {
  const defs =
    mode === 'movies'
      ? [
          { title: 'Popular Movies', catalogId: 'movie/top' },
          { title: 'New Releases', catalogId: 'movie/year' },
          { title: 'Action & Adventure', catalogId: 'movie/top/genre=Action' },
          { title: 'Sci-Fi', catalogId: 'movie/top/genre=Sci-Fi' },
          { title: 'Thriller', catalogId: 'movie/top/genre=Thriller' }
        ]
      : mode === 'series'
      ? [
          { title: 'Popular TV Series', catalogId: 'series/top' },
          { title: 'New TV Series', catalogId: 'series/year' },
          { title: 'Drama Series', catalogId: 'series/top/genre=Drama' },
          { title: 'Action Series', catalogId: 'series/top/genre=Action' },
          { title: 'Sci-Fi Series', catalogId: 'series/top/genre=Sci-Fi' }
        ]
      : [
          { title: 'Popular Movies', catalogId: 'movie/top' },
          { title: 'Featured Movies', catalogId: 'movie/year' },
          { title: 'Popular TV Series', catalogId: 'series/top' },
          { title: 'Action Movies', catalogId: 'movie/top/genre=Action' }
        ];

  const rows = await Promise.all(
    defs.map(async (d) => {
      try {
        const items = await fetchCinemetaCatalog(d.catalogId, 0);
        return { title: d.title, catalogId: d.catalogId, items: items.slice(0, 18) };
      } catch {
        return { title: d.title, catalogId: d.catalogId, items: [] };
      }
    })
  );

  return rows.filter((r) => r.items.length > 0);
}

export async function fetchSeriesMeta(id: string, type: 'movie' | 'series'): Promise<SeriesMeta> {
  const res = await fetch(`${BASE}/meta/${type}/${id}.json`);
  if (!res.ok) throw new Error(`Cinemeta meta HTTP ${res.status}`);
  const data = (await res.json()) as { meta?: CinemetaMeta };
  const m = data.meta || { id };

  const seasons: Record<number, EpisodeItem[]> = {};
  if (Array.isArray(m.videos)) {
    for (const v of m.videos) {
      const seasonNum = v.season ?? 0;
      if (seasonNum <= 0) continue; // Skip specials by default
      if (!seasons[seasonNum]) seasons[seasonNum] = [];
      seasons[seasonNum].push({
        id: v.id,
        season: seasonNum,
        episode: v.episode ?? seasons[seasonNum].length + 1,
        title: v.title || v.name || `Episode ${v.episode ?? seasons[seasonNum].length + 1}`,
        overview: v.overview || '',
        released: v.released,
        thumbnail: v.thumbnail
      });
    }
    for (const k of Object.keys(seasons)) {
      seasons[Number(k)].sort((a, b) => a.episode - b.episode);
    }
  }

  return {
    id: m.id || id,
    title: m.name || m.title || id,
    posterUrl: m.poster || '',
    backgroundUrl: m.background || m.poster || '',
    year: m.releaseInfo || m.year || '',
    rating: m.imdbRating || '',
    overview: m.description || '',
    genres: m.genres || [],
    type,
    seasons
  };
}
