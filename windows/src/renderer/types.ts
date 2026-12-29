export interface TelegramVideoPart {
  messageId: number;
  chatId: number;
  fileName: string;
  fileSize: number;
  duration: number;
  fileId: number;
  mimeType: string;
  thumbnailFileId?: number;
  caption?: string;
}

export interface MediaItem {
  id: string;
  title: string;
  posterUrl: string;
  backgroundUrl?: string;
  year: string;
  rating: string;
  overview: string;
  type: 'channel' | 'topic' | 'telegram_media' | 'movie' | 'series' | 'history_group';
  streamUrl?: string;
  originalFileName?: string;
  fileSize?: number;
  mimeType?: string;
  chatId?: number;
  messageId?: number;
  topicId?: number;
  fileId?: number;
  parts?: TelegramVideoPart[];
  isForum?: boolean;
}

export interface EpisodeItem {
  id: string;
  season: number;
  episode: number;
  title: string;
  overview: string;
  released?: string;
  thumbnail?: string;
}

export interface SeriesMeta {
  id: string;
  title: string;
  posterUrl: string;
  backgroundUrl?: string;
  year: string;
  rating: string;
  overview: string;
  genres: string[];
  type: 'movie' | 'series';
  seasons: Record<number, EpisodeItem[]>;
}

export interface StreamMatch {
  item: MediaItem;
  score: number;
  quality: string;
  channelTitle: string;
}

export interface DownloadItem {
  id: string;
  title: string;
  fileName: string;
  outputPath: string;
  posterUrl?: string;
  status: 'queued' | 'downloading' | 'combining' | 'paused' | 'completed' | 'failed';
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  error?: string;
  isMultiPart: boolean;
  parts?: TelegramVideoPart[];
  createdAt: number;
}

export interface SplitDownloadOptions {
  mode: 'combine' | 'separate';
  reverseOrder?: boolean;
  singlePart?: TelegramVideoPart;
}

export interface AppSettings {
  apiId: number;
  apiHash: string;
  downloadDir: string;
  maxConcurrentDownloads: number;
  preferredPlayer: 'auto' | 'mpv' | 'vlc' | 'system' | 'custom';
  customPlayerPath: string;
  alwaysResume: boolean;
  autoClearCacheOnExit: boolean;
  defaultOpenChannels: boolean;
  prefetchBufferMb: number;
  launchOnStartup: boolean;
  runInBackground: boolean;
  monitoredChannels: string[];
}

export interface AuthStatus {
  state: 'unconfigured' | 'initializing' | 'wait_phone' | 'wait_code' | 'wait_password' | 'ready' | 'closed' | 'error';
  message?: string;
  user?: { id: number; firstName: string; lastName?: string; username?: string; phone?: string };
}

export interface LogEntry {
  timestamp: string;
  tag: string;
  message: string;
  isError?: boolean;
}

export interface TeleflixApi {
  getAuthStatus: () => Promise<AuthStatus>;
  initTdlib: (apiId: number, apiHash: string) => Promise<AuthStatus>;
  sendPhone: (phone: string) => Promise<AuthStatus>;
  sendCode: (code: string) => Promise<AuthStatus>;
  sendPassword: (password: string) => Promise<AuthStatus>;
  logout: () => Promise<void>;
  getCacheSize: () => Promise<number>;
  getStorageBreakdown: () => Promise<{ cacheBytes: number; tdlibDbBytes: number; otherBytes: number }>;
  clearCache: (clearPosters?: boolean) => Promise<{ freedBytes: number }>;
  probeZipCompression: (fileId: number, totalSize?: number) => Promise<number>;
  onAuthStatus: (cb: (status: AuthStatus) => void) => () => void;

  listChannels: () => Promise<MediaItem[]>;
  getForumTopics: (chatId: number) => Promise<MediaItem[]>;
  fetchChannelMedia: (
    chatId: number,
    fromMessageId?: number,
    limit?: number,
    topicId?: number,
    query?: string
  ) => Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }>;
  fetchPinnedMedia: (chatId: number, topicId?: number) => Promise<MediaItem[]>;
  fetchFromBeginning: (chatId: number, topicId?: number) => Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }>;
  fetchMediaAroundMessage: (
    chatId: number,
    targetMsgId: number,
    topicId?: number
  ) => Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }>;
  searchStreams: (
    title: string,
    year?: string,
    season?: number,
    episode?: number
  ) => Promise<StreamMatch[]>;
  searchMedia: (query: string, includeAudio?: boolean) => Promise<MediaItem[]>;

  getDiscoveryRows: (
    mode?: 'home' | 'movies' | 'series'
  ) => Promise<Array<{ title: string; catalogId: string; items: MediaItem[] }>>;
  getCatalog: (catalogId: string, skip?: number) => Promise<MediaItem[]>;
  searchCinemeta: (query: string) => Promise<MediaItem[]>;
  getSeriesMeta: (id: string, type: 'movie' | 'series') => Promise<SeriesMeta>;

  playItem: (item: MediaItem, startPositionMs?: number) => Promise<{ launched: string; streamUrl: string }>;
  copyText: (text: string) => Promise<void>;
  pickFolder: () => Promise<string | null>;
  pickExecutable: () => Promise<string | null>;
  showInFolder: (filePath: string) => Promise<void>;

  getDownloads: () => Promise<DownloadItem[]>;
  enqueueDownload: (item: MediaItem, options?: SplitDownloadOptions) => Promise<DownloadItem | null>;
  enqueueBatchDownload: (items: MediaItem[]) => Promise<DownloadItem[]>;
  pauseDownload: (id: string) => Promise<void>;
  resumeDownload: (id: string) => Promise<void>;
  removeDownload: (id: string, deleteFile?: boolean) => Promise<void>;
  clearAllDownloads: () => Promise<void>;
  onDownloadsUpdated: (cb: (items: DownloadItem[]) => void) => () => void;

  getMyList: () => Promise<MediaItem[]>;
  toggleMyList: (item: MediaItem) => Promise<{ bookmarked: boolean; items: MediaItem[] }>;
  clearMyList: () => Promise<void>;
  getWatchHistory: () => Promise<MediaItem[]>;
  removeWatchHistory: (id: string) => Promise<MediaItem[]>;
  clearWatchHistory: () => Promise<void>;
  getResumePoint: (id: string) => Promise<{ positionMs: number; durationMs: number } | null>;
  resetResumePoint: (id: string) => Promise<void>;

  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  getLogs: () => Promise<LogEntry[]>;
  clearLogs: () => Promise<void>;
}

declare global {
  interface Window {
    teleflix: TeleflixApi;
  }
}
