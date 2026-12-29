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
  catalogTarget?: string;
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
  chatId?: number;
  messageId?: number;
  fileId?: number;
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

export type TelegramAuthState =
  | 'unconfigured'
  | 'initializing'
  | 'wait_phone'
  | 'wait_code'
  | 'wait_password'
  | 'ready'
  | 'closed'
  | 'error';

export interface AuthStatus {
  state: TelegramAuthState;
  message?: string;
  user?: {
    id: number;
    firstName: string;
    lastName?: string;
    username?: string;
    phone?: string;
  };
}

export interface LogEntry {
  timestamp: string;
  tag: string;
  message: string;
  isError?: boolean;
}

export interface StoreSchema {
  settings: AppSettings;
  myList: MediaItem[];
  watchHistory: MediaItem[];
  resumePoints: Record<string, { positionMs: number; durationMs: number; updatedAt: number }>;
  downloads: DownloadItem[];
}
