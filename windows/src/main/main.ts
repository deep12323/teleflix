import path from 'path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, session, shell } from 'electron';
import { LocalStore } from './store';
import { TdlibService } from './tdlibService';
import { StreamingProxy } from './streamingProxy';
import { DesktopDownloadManager } from './downloadManager';
import { fetchCinemetaCatalog, fetchDiscoveryRows, fetchSeriesMeta, searchCinemeta } from './cinemeta';
import { launchExternalPlayer } from './playerHelper';
import { TeleflixLogger } from './logger';
import { formatFileSize, groupTelegramVideos, isZipArchiveFilename } from './mediaParser';
import { AppSettings, MediaItem, SplitDownloadOptions, TelegramVideoPart } from './types';

let mainWindow: BrowserWindow | null = null;
let logger: TeleflixLogger;
let store: LocalStore;
let tdlib: TdlibService;
let proxy: StreamingProxy;
let downloads: DesktopDownloadManager;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#0B0B0F',
    title: 'TELEFLIX',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpc(): void {
  tdlib.on('auth-status', (status) => {
    mainWindow?.webContents.send('auth:status-changed', status);
  });
  downloads.on('updated', (items) => {
    mainWindow?.webContents.send('downloads:updated', items);
  });

  ipcMain.handle('auth:status', () => tdlib.getAuthStatus());
  ipcMain.handle('auth:init', (_, apiId: number, apiHash: string) => {
    store.updateSettings({ apiId, apiHash });
    return tdlib.init(apiId, apiHash);
  });
  ipcMain.handle('auth:phone', (_, phone: string) => tdlib.sendPhone(phone));
  ipcMain.handle('auth:code', (_, code: string) => tdlib.sendCode(code));
  ipcMain.handle('auth:password', (_, password: string) => tdlib.sendPassword(password));
  ipcMain.handle('auth:logout', () => tdlib.logout());
  ipcMain.handle('tdlib:cache-size', () => tdlib.getCacheSizeBytes());
  ipcMain.handle('tdlib:storage-breakdown', async () => {
    const td = await tdlib.getStorageBreakdown();
    const chromiumCacheBytes = await session.defaultSession.getCacheSize().catch(() => 0);
    const otherBytes = tdlib.getOtherUserDataBytes();
    return {
      cacheBytes: td.tdlibFilesBytes + chromiumCacheBytes,
      tdlibDbBytes: td.tdlibDbBytes,
      otherBytes
    };
  });
  ipcMain.handle('tdlib:clear-cache', async (_, clearPosters = true) => {
    const res = await tdlib.clearCache(clearPosters);
    if (clearPosters) {
      const chromeBefore = await session.defaultSession.getCacheSize().catch(() => 0);
      await session.defaultSession.clearCache().catch(() => undefined);
      return { freedBytes: res.freedBytes + chromeBefore };
    }
    return res;
  });
  ipcMain.handle('proxy:probe-zip', (_, fileId: number, totalSize = 0) => proxy.probeZipCompression(fileId, totalSize));

  ipcMain.handle('telegram:channels', () => tdlib.listChannels((fileId) => proxy.getThumbnailUrl(fileId)));
  ipcMain.handle('telegram:topics', (_, chatId: number) => tdlib.getForumTopics(chatId));
  ipcMain.handle(
    'telegram:channel-media',
    (_, chatId: number, fromMessageId: number, limit: number, topicId = 0, query = '') =>
      tdlib.fetchChannelMedia(
        chatId,
        fromMessageId,
        limit,
        topicId,
        query,
        (fileId) => proxy.getThumbnailUrl(fileId),
        (fileId, fileName, fileSize) => proxy.getFileUrl(fileId, fileName, fileSize),
        (parts, baseName) => proxy.getMergedUrl(parts, baseName),
        (fileId, fileName, fileSize) => proxy.getZipUrl(fileId, fileName, fileSize)
      )
  );
  ipcMain.handle(
    'telegram:pinned',
    (_, chatId: number, topicId = 0) =>
      tdlib.fetchPinnedMedia(
        chatId,
        topicId,
        (fileId) => proxy.getThumbnailUrl(fileId),
        (fileId, fileName, fileSize) => proxy.getFileUrl(fileId, fileName, fileSize),
        (parts, baseName) => proxy.getMergedUrl(parts, baseName),
        (fileId, fileName, fileSize) => proxy.getZipUrl(fileId, fileName, fileSize)
      )
  );
  ipcMain.handle(
    'telegram:beginning',
    (_, chatId: number, topicId = 0) =>
      tdlib.fetchFromBeginning(
        chatId,
        topicId,
        (fileId) => proxy.getThumbnailUrl(fileId),
        (fileId, fileName, fileSize) => proxy.getFileUrl(fileId, fileName, fileSize),
        (parts, baseName) => proxy.getMergedUrl(parts, baseName),
        (fileId, fileName, fileSize) => proxy.getZipUrl(fileId, fileName, fileSize)
      )
  );
  ipcMain.handle(
    'telegram:around',
    (_, chatId: number, targetMsgId: number, topicId = 0) =>
      tdlib.fetchMediaAroundMessage(
        chatId,
        targetMsgId,
        topicId,
        (fileId) => proxy.getThumbnailUrl(fileId),
        (fileId, fileName, fileSize) => proxy.getFileUrl(fileId, fileName, fileSize),
        (parts, baseName) => proxy.getMergedUrl(parts, baseName),
        (fileId, fileName, fileSize) => proxy.getZipUrl(fileId, fileName, fileSize)
      )
  );
  ipcMain.handle(
    'telegram:search-streams',
    (_, title: string, year?: string, season?: number, episode?: number) =>
      tdlib.searchMonitoredChannels(
        store.getSettings().monitoredChannels,
        title,
        year,
        season,
        episode,
        (fileId) => proxy.getThumbnailUrl(fileId),
        (fileId, fileName, fileSize) => proxy.getFileUrl(fileId, fileName, fileSize),
        (parts, baseName) => proxy.getMergedUrl(parts, baseName),
        (fileId, fileName, fileSize) => proxy.getZipUrl(fileId, fileName, fileSize)
      )
  );
  ipcMain.handle(
    'telegram:search-media',
    (_, query: string, includeAudio = true) =>
      tdlib.searchMedia(
        store.getSettings().monitoredChannels,
        query,
        includeAudio,
        (fileId) => proxy.getThumbnailUrl(fileId),
        (fileId, fileName, fileSize) => proxy.getFileUrl(fileId, fileName, fileSize),
        (parts, baseName) => proxy.getMergedUrl(parts, baseName),
        (fileId, fileName, fileSize) => proxy.getZipUrl(fileId, fileName, fileSize)
      )
  );

  ipcMain.handle('cinemeta:discovery', (_, mode: 'home' | 'movies' | 'series' = 'home') => fetchDiscoveryRows(mode));
  ipcMain.handle('cinemeta:catalog', (_, catalogId: string, skip: number) => fetchCinemetaCatalog(catalogId, skip));
  ipcMain.handle('cinemeta:search', (_, query: string) => searchCinemeta(query));
  ipcMain.handle('cinemeta:meta', (_, id: string, type: 'movie' | 'series') => fetchSeriesMeta(id, type));

  ipcMain.handle('player:launch', async (_, item: MediaItem, startPositionMs: number) => {
    // Match Android MainActivity: always refresh TDLib fileId(s) from (chatId, messageId) before playback
    // so Watch History & My List items never fail with stale fileIds after a TDLib restart.
    let activeItem: MediaItem = item;
    let streamUrl = '';

    if (item.parts && item.parts.length > 1) {
      const freshParts = await Promise.all(
        item.parts.map(async (p) => {
          if (p.chatId && p.messageId) {
            const fresh = await tdlib.refreshMessageFile(p.chatId, p.messageId);
            if (fresh && fresh.fileId) {
              return {
                ...p,
                fileId: fresh.fileId,
                fileSize: p.fileSize || fresh.fileSize,
                fileName: p.fileName || fresh.fileName
              };
            }
          }
          return p;
        })
      );
      activeItem = { ...item, parts: freshParts };
      streamUrl = proxy.getMergedUrl(freshParts, activeItem.originalFileName || activeItem.title);
    } else {
      let chatId = item.chatId || item.parts?.[0]?.chatId || 0;
      let messageId = item.messageId || item.parts?.[0]?.messageId || 0;
      if ((!chatId || !messageId) && item.id) {
        const cleanId = item.id.replace(/^(single_|stream_|automovie_|zip_)/, '');
        const segs = cleanId.split('_');
        if (segs.length >= 2) {
          const c = Number(segs[0]);
          const m = Number(segs[1]);
          if (Number.isFinite(c) && Number.isFinite(m) && c !== 0 && m !== 0) {
            chatId = c;
            messageId = m;
          }
        }
      }
      if (chatId && messageId) {
        const fresh = await tdlib.refreshMessageFile(chatId, messageId);
        if (fresh && fresh.fileId) {
          const fileName = item.originalFileName || fresh.fileName || item.title;
          const fileSize = item.fileSize || fresh.fileSize || 0;
          const isZip =
            item.id.startsWith('zip_') ||
            item.mimeType === 'application/zip' ||
            item.mimeType === 'application/x-zip-compressed' ||
            /\.zip$/i.test(fileName);
          activeItem = { ...item, chatId, messageId, fileId: fresh.fileId, fileSize };
          streamUrl = isZip
            ? proxy.getZipUrl(fresh.fileId, fileName, fileSize)
            : proxy.getFileUrl(fresh.fileId, fileName, fileSize);
        }
      }
    }

    if (!streamUrl) {
      streamUrl =
        (item.streamUrl ? proxy.refreshUrl(item.streamUrl) : '') ||
        (item.parts && item.parts.length > 1
          ? proxy.getMergedUrl(item.parts, item.originalFileName || item.title)
          : item.fileId
          ? proxy.getFileUrl(item.fileId, item.originalFileName || item.title, item.fileSize || 0)
          : '');
    }
    if (!streamUrl) throw new Error('No playable stream URL available');
    store.addWatchHistory({ ...activeItem, streamUrl });
    logger.log('History', `Saved "${activeItem.title}" to Watch History (total=${store.getWatchHistory().length})`);
    const result = await launchExternalPlayer(
      streamUrl,
      activeItem.title,
      startPositionMs,
      store.getSettings(),
      logger,
      (posMs, durMs) => {
        store.setResumePoint(activeItem.id, posMs, durMs);
      },
      () => {
        if (!store.getSettings().autoClearCacheOnExit) return;
        const targetIds = activeItem.parts && activeItem.parts.length > 0
          ? activeItem.parts.map((p) => p.fileId).filter(Boolean)
          : activeItem.fileId
          ? [activeItem.fileId]
          : [];
        logger.log('Cache', `Player exited for "${activeItem.title}" — clearing video/audio/temp cache`);
        for (const fid of targetIds) {
          if (downloads.hasActiveDownloadForFile(fid)) {
            logger.log('Cache', `Skipped fileId=${fid} (active download in progress)`);
            continue;
          }
          void tdlib.deleteFile(fid);
        }
        void tdlib.clearCache(false);
      }
    );
    return { ...result, streamUrl };
  });

  ipcMain.handle('system:copy', (_, text: string) => {
    clipboard.writeText(text);
  });
  ipcMain.handle('system:pick-folder', async () => {
    const res = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });
  ipcMain.handle('system:pick-exe', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Executables', extensions: ['exe', 'app', '*'] }]
    });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });
  ipcMain.handle('system:show-in-folder', (_, filePath: string) => {
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle('downloads:list', () => downloads.getDownloads());
  ipcMain.handle('downloads:enqueue', (_, item: MediaItem, options?: SplitDownloadOptions) =>
    downloads.enqueueMediaItem(item, options)
  );
  ipcMain.handle('downloads:enqueue-batch', (_, items: MediaItem[]) => downloads.enqueueBatch(items));
  ipcMain.handle('downloads:pause', (_, id: string) => downloads.pause(id));
  ipcMain.handle('downloads:resume', (_, id: string) => downloads.resume(id));
  ipcMain.handle('downloads:remove', (_, id: string, deleteFile: boolean) => downloads.remove(id, deleteFile));
  ipcMain.handle('downloads:clear', () => downloads.clearAll());

  const refreshMediaUrls = (items: MediaItem[]): MediaItem[] =>
    items.map((it) => {
      const isLocalThumb =
        !it.posterUrl ||
        it.posterUrl.startsWith('http://127.0.0.1:') ||
        it.posterUrl.startsWith('http://localhost:');
      const chatId = it.chatId || it.parts?.[0]?.chatId || 0;
      const messageId = it.messageId || it.parts?.[0]?.messageId || 0;
      const posterUrl =
        isLocalThumb && chatId && messageId
          ? proxy.getMessageThumbnailUrl(chatId, messageId)
          : proxy.refreshUrl(it.posterUrl);
      return {
        ...it,
        posterUrl,
        streamUrl: it.streamUrl ? proxy.refreshUrl(it.streamUrl) : it.streamUrl
      };
    });

  const buildGroupedWatchHistory = (rawItems: MediaItem[]): MediaItem[] => {
    const seenIds = new Set<string>();
    const deduped: MediaItem[] = [];
    for (const it of rawItems) {
      const key = it.id || it.streamUrl || '';
      if (!key || seenIds.has(key)) continue;
      seenIds.add(key);
      deduped.push(it);
    }

    const extractChatMsg = (it: MediaItem): { chatId: number; messageId: number } => {
      let chatId = it.chatId || it.parts?.[0]?.chatId || 0;
      let messageId = it.messageId || it.parts?.[0]?.messageId || 0;
      if ((!chatId || !messageId) && it.id) {
        const clean = it.id.replace(/^(single_|stream_|automovie_|zip_|group_)/, '');
        const segs = clean.split('_');
        if (segs.length >= 2) {
          const c = Number(segs[0]);
          const m = Number(segs[1]);
          if (Number.isFinite(c) && Number.isFinite(m) && c !== 0 && m !== 0) {
            chatId = c;
            messageId = m;
          }
        }
      }
      return { chatId, messageId };
    };

    const singles: Array<{ item: MediaItem; part: TelegramVideoPart }> = [];
    const partToItem = new Map<string, MediaItem>();
    const out: MediaItem[] = [];

    deduped.forEach((it, idx) => {
      if (it.parts && it.parts.length > 1) {
        const isZipGroup = it.parts.some((p) => isZipArchiveFilename(p.fileName, p.mimeType)) ||
          isZipArchiveFilename(it.originalFileName || it.title, it.mimeType);
        out.push({
          ...it,
          type: isZipGroup ? 'telegram_media' : 'history_group',
          year: 'Watched'
        });
        return;
      }
      const { chatId, messageId } = extractChatMsg(it);
      const fakeMsgId = messageId || idx + 1_000_000;
      const part: TelegramVideoPart = {
        messageId: fakeMsgId,
        chatId,
        fileName: it.originalFileName || it.title,
        fileSize: it.fileSize || 0,
        duration: 0,
        fileId: it.fileId || 0,
        mimeType: it.mimeType || 'video/mp4',
        caption: it.overview || ''
      };
      singles.push({ item: it, part });
      partToItem.set(`${chatId}_${fakeMsgId}`, it);
    });

    const grouped = groupTelegramVideos(singles.map((s) => s.part));
    for (const g of grouped) {
      if (g.isGroup && g.parts.length > 1) {
        const matched = g.parts.map((p) => partToItem.get(`${p.chatId}_${p.messageId}`)).filter(Boolean) as MediaItem[];
        const mostRecent = matched[0];
        if (!mostRecent) continue;
        const totalSize = g.parts.reduce((acc, p) => acc + (p.fileSize || 0), 0);
        const firstChat = g.parts[0].chatId || mostRecent.chatId || 0;
        const isZipGroup = g.parts.some((p) => isZipArchiveFilename(p.fileName, p.mimeType));
        out.push({
          id: `group_${firstChat}_${g.baseName}`,
          title: g.baseName,
          posterUrl: mostRecent.posterUrl,
          year: 'Watched',
          rating: isZipGroup ? `Archive (${g.parts.length} parts)` : `Split Pack (${g.parts.length} parts)`,
          overview: `Multi-part pack: ${g.baseName} (${g.parts.length} parts • ${formatFileSize(totalSize)})`,
          type: isZipGroup ? 'telegram_media' : 'history_group',
          streamUrl: mostRecent.streamUrl,
          originalFileName: g.baseName,
          fileSize: totalSize,
          chatId: firstChat,
          parts: g.parts
        });
      } else {
        const p = g.parts[0];
        const orig = partToItem.get(`${p.chatId}_${p.messageId}`);
        if (orig) out.push(orig);
      }
    }

    return out;
  };

  ipcMain.handle('store:mylist', () => refreshMediaUrls(store.getMyList()));
  ipcMain.handle('store:toggle-mylist', (_, item: MediaItem) => {
    const res = store.toggleMyList(item);
    return { bookmarked: res.bookmarked, items: refreshMediaUrls(res.items) };
  });
  ipcMain.handle('store:clear-mylist', () => store.clearMyList());
  ipcMain.handle('store:history', () => refreshMediaUrls(buildGroupedWatchHistory(store.getWatchHistory())));
  ipcMain.handle('store:remove-history', (_, id: string) => refreshMediaUrls(buildGroupedWatchHistory(store.removeWatchHistory(id))));
  ipcMain.handle('store:clear-history', () => store.clearWatchHistory());
  ipcMain.handle('store:get-resume', (_, id: string) => store.getResumePoint(id));
  ipcMain.handle('store:reset-resume', (_, id: string) => store.setResumePoint(id, 0, 0));

  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:update', (_, patch: Partial<AppSettings>) => {
    const updated = store.updateSettings(patch);
    if (typeof patch.launchOnStartup === 'boolean' && process.platform === 'win32') {
      try {
        app.setLoginItemSettings({ openAtLogin: patch.launchOnStartup });
      } catch (err) {
        logger.log('Settings', `openAtLogin error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (typeof patch.prefetchBufferMb === 'number') {
      proxy.setChunkSizeMb(patch.prefetchBufferMb);
    }
    return updated;
  });
  ipcMain.handle('logs:get', () => logger.getLogs());
  ipcMain.handle('logs:clear', () => logger.clear());
}

app.whenReady().then(async () => {
  logger = new TeleflixLogger();
  store = new LocalStore();
  tdlib = new TdlibService(logger);
  proxy = new StreamingProxy(tdlib, logger);
  downloads = new DesktopDownloadManager(store, tdlib, logger);
  proxy.setActiveDownloadChecker((fid) => downloads.hasActiveDownloadForFile(fid));

  await proxy.start();
  const s = store.getSettings();
  if (s.autoClearCacheOnExit) {
    tdlib.cleanupStaleFilesOnStartup();
  }
  proxy.setChunkSizeMb(s.prefetchBufferMb || 1);
  registerIpc();
  createWindow();

  if (s.apiId && s.apiHash) {
    void tdlib.init(s.apiId, s.apiHash);
  }
});

app.on('before-quit', () => {
  if (store?.getSettings().autoClearCacheOnExit) {
    void tdlib?.clearCache(false);
  }
});

app.on('window-all-closed', () => {
  proxy?.stop();
  void tdlib?.close();
  if (process.platform !== 'darwin') app.quit();
});
