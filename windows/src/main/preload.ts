import { contextBridge, ipcRenderer } from 'electron';
import {
  AppSettings,
  AuthStatus,
  DownloadItem,
  LogEntry,
  MediaItem,
  SeriesMeta,
  SplitDownloadOptions,
  StreamMatch
} from './types';

export const teleflixApi = {
  // Auth / TDLib
  getAuthStatus: (): Promise<AuthStatus> => ipcRenderer.invoke('auth:status'),
  initTdlib: (apiId: number, apiHash: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:init', apiId, apiHash),
  sendPhone: (phone: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:phone', phone),
  sendCode: (code: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:code', code),
  sendPassword: (password: string): Promise<AuthStatus> => ipcRenderer.invoke('auth:password', password),
  logout: (): Promise<void> => ipcRenderer.invoke('auth:logout'),
  getCacheSize: (): Promise<number> => ipcRenderer.invoke('tdlib:cache-size'),
  getStorageBreakdown: (): Promise<{ cacheBytes: number; tdlibDbBytes: number; otherBytes: number }> =>
    ipcRenderer.invoke('tdlib:storage-breakdown'),
  clearCache: (clearPosters = true): Promise<{ freedBytes: number }> => ipcRenderer.invoke('tdlib:clear-cache', clearPosters),
  probeZipCompression: (fileId: number, totalSize = 0): Promise<number> => ipcRenderer.invoke('proxy:probe-zip', fileId, totalSize),
  onAuthStatus: (cb: (status: AuthStatus) => void) => {
    const handler = (_: unknown, s: AuthStatus) => cb(s);
    ipcRenderer.on('auth:status-changed', handler);
    return () => ipcRenderer.removeListener('auth:status-changed', handler);
  },

  // Channels, Topics & Stream Matcher
  listChannels: (): Promise<MediaItem[]> => ipcRenderer.invoke('telegram:channels'),
  getForumTopics: (chatId: number): Promise<MediaItem[]> => ipcRenderer.invoke('telegram:topics', chatId),
  fetchChannelMedia: (
    chatId: number,
    fromMessageId = 0,
    limit = 60,
    topicId = 0,
    query = ''
  ): Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }> =>
    ipcRenderer.invoke('telegram:channel-media', chatId, fromMessageId, limit, topicId, query),
  fetchPinnedMedia: (chatId: number, topicId = 0): Promise<MediaItem[]> =>
    ipcRenderer.invoke('telegram:pinned', chatId, topicId),
  fetchFromBeginning: (chatId: number, topicId = 0): Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }> =>
    ipcRenderer.invoke('telegram:beginning', chatId, topicId),
  fetchMediaAroundMessage: (
    chatId: number,
    targetMsgId: number,
    topicId = 0
  ): Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }> =>
    ipcRenderer.invoke('telegram:around', chatId, targetMsgId, topicId),
  searchStreams: (
    title: string,
    year?: string,
    season?: number,
    episode?: number
  ): Promise<StreamMatch[]> => ipcRenderer.invoke('telegram:search-streams', title, year, season, episode),
  searchMedia: (query: string, includeAudio = true): Promise<MediaItem[]> =>
    ipcRenderer.invoke('telegram:search-media', query, includeAudio),

  // Discovery / Cinemeta
  getDiscoveryRows: (
    mode: 'home' | 'movies' | 'series' = 'home'
  ): Promise<Array<{ title: string; catalogId: string; items: MediaItem[] }>> =>
    ipcRenderer.invoke('cinemeta:discovery', mode),
  getCatalog: (catalogId: string, skip = 0): Promise<MediaItem[]> =>
    ipcRenderer.invoke('cinemeta:catalog', catalogId, skip),
  searchCinemeta: (query: string): Promise<MediaItem[]> => ipcRenderer.invoke('cinemeta:search', query),
  getSeriesMeta: (id: string, type: 'movie' | 'series'): Promise<SeriesMeta> =>
    ipcRenderer.invoke('cinemeta:meta', id, type),

  // Player & System
  playItem: (item: MediaItem, startPositionMs = 0): Promise<{ launched: string; streamUrl: string }> =>
    ipcRenderer.invoke('player:launch', item, startPositionMs),
  copyText: (text: string): Promise<void> => ipcRenderer.invoke('system:copy', text),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('system:pick-folder'),
  pickExecutable: (): Promise<string | null> => ipcRenderer.invoke('system:pick-exe'),
  showInFolder: (filePath: string): Promise<void> => ipcRenderer.invoke('system:show-in-folder', filePath),

  // Downloads
  getDownloads: (): Promise<DownloadItem[]> => ipcRenderer.invoke('downloads:list'),
  enqueueDownload: (item: MediaItem, options?: SplitDownloadOptions): Promise<DownloadItem | null> =>
    ipcRenderer.invoke('downloads:enqueue', item, options),
  enqueueBatchDownload: (items: MediaItem[]): Promise<DownloadItem[]> =>
    ipcRenderer.invoke('downloads:enqueue-batch', items),
  pauseDownload: (id: string): Promise<void> => ipcRenderer.invoke('downloads:pause', id),
  resumeDownload: (id: string): Promise<void> => ipcRenderer.invoke('downloads:resume', id),
  removeDownload: (id: string, deleteFile = false): Promise<void> =>
    ipcRenderer.invoke('downloads:remove', id, deleteFile),
  clearAllDownloads: (): Promise<void> => ipcRenderer.invoke('downloads:clear'),
  onDownloadsUpdated: (cb: (items: DownloadItem[]) => void) => {
    const handler = (_: unknown, items: DownloadItem[]) => cb(items);
    ipcRenderer.on('downloads:updated', handler);
    return () => ipcRenderer.removeListener('downloads:updated', handler);
  },

  // Library, History, Resume
  getMyList: (): Promise<MediaItem[]> => ipcRenderer.invoke('store:mylist'),
  toggleMyList: (item: MediaItem): Promise<{ bookmarked: boolean; items: MediaItem[] }> =>
    ipcRenderer.invoke('store:toggle-mylist', item),
  clearMyList: (): Promise<void> => ipcRenderer.invoke('store:clear-mylist'),
  getWatchHistory: (): Promise<MediaItem[]> => ipcRenderer.invoke('store:history'),
  removeWatchHistory: (id: string): Promise<MediaItem[]> => ipcRenderer.invoke('store:remove-history', id),
  clearWatchHistory: (): Promise<void> => ipcRenderer.invoke('store:clear-history'),
  getResumePoint: (id: string): Promise<{ positionMs: number; durationMs: number } | null> =>
    ipcRenderer.invoke('store:get-resume', id),
  resetResumePoint: (id: string): Promise<void> => ipcRenderer.invoke('store:reset-resume', id),

  // Settings & Logs
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch: Partial<AppSettings>): Promise<AppSettings> => ipcRenderer.invoke('settings:update', patch),
  getLogs: (): Promise<LogEntry[]> => ipcRenderer.invoke('logs:get'),
  clearLogs: (): Promise<void> => ipcRenderer.invoke('logs:clear')
};

contextBridge.exposeInMainWorld('teleflix', teleflixApi);
