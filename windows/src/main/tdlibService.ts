import path from 'path';
import fs from 'fs';
import { EventEmitter } from 'events';
import { app } from 'electron';
import { AuthStatus, MediaItem, StreamMatch, TelegramVideoPart } from './types';
import { formatFileSize, groupTelegramVideos, isZipArchiveFilename } from './mediaParser';
import { rankStreamMatches } from './telegramSearchMatcher';
import { TeleflixLogger } from './logger';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTdClient = any;

export interface TdFileInfo {
  id: number;
  size: number;
  expected_size: number;
  local: {
    path: string;
    is_downloading_active: boolean;
    is_downloading_completed: boolean;
    download_offset: number;
    downloaded_prefix_size: number;
    downloaded_size: number;
  };
}

export class TdlibService extends EventEmitter {
  private client: AnyTdClient | null = null;
  private status: AuthStatus = { state: 'unconfigured' };
  private apiId = 0;
  private apiHash = '';

  constructor(private logger: TeleflixLogger) {
    super();
  }

  getAuthStatus(): AuthStatus {
    return this.status;
  }

  private setStatus(next: AuthStatus): void {
    this.status = next;
    this.emit('auth-status', next);
  }

  async init(apiId: number, apiHash: string): Promise<AuthStatus> {
    if (!apiId || !apiHash.trim()) {
      this.setStatus({ state: 'unconfigured', message: 'Enter your Telegram API ID and API Hash in Settings.' });
      return this.status;
    }

    if (
      this.client &&
      this.apiId === apiId &&
      this.apiHash === apiHash.trim() &&
      this.status.state !== 'closed' &&
      this.status.state !== 'error'
    ) {
      return this.status;
    }

    await this.close();

    this.apiId = apiId;
    this.apiHash = apiHash.trim();
    this.setStatus({ state: 'initializing', message: 'Starting TDLib...' });
    this.logger.log('TDLib', 'Initializing TDLib client');

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const tdl = require('tdl');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { getTdjson } = require('prebuilt-tdlib');

      let tdjsonPath: string = getTdjson();
      const asarSegment = `app.asar${path.sep}`;
      if (tdjsonPath.includes(asarSegment) && !tdjsonPath.includes(`app.asar.unpacked${path.sep}`)) {
        tdjsonPath = tdjsonPath.replace(asarSegment, `app.asar.unpacked${path.sep}`);
      }
      const tdlibDir = path.dirname(tdjsonPath);
      if (process.platform === 'win32' && tdlibDir) {
        const currentPath = process.env.PATH || '';
        if (!currentPath.includes(tdlibDir)) {
          process.env.PATH = `${tdlibDir};${currentPath}`;
        }
      }
      this.logger.log('TDLib', `Resolved tdjson: ${tdjsonPath} (exists=${fs.existsSync(tdjsonPath)})`);

      tdl.configure({ tdjson: tdjsonPath });

      const tdRoot = path.join(app.getPath('userData'), 'tdlib');
      fs.mkdirSync(tdRoot, { recursive: true });

      this.client = tdl.createClient({
        apiId: this.apiId,
        apiHash: this.apiHash,
        databaseDirectory: path.join(tdRoot, 'db'),
        filesDirectory: path.join(tdRoot, 'files'),
        useMessageDatabase: true,
        useSecretChats: false,
        systemLanguageCode: 'en',
        deviceModel: 'Teleflix Windows',
        applicationVersion: '1.0.45'
      });

      this.client.on('error', (err: Error) => {
        this.logger.log('TDLib:ERR', err.message);
        this.emit('tdlib-error', err.message);
      });

      this.client.on('update', (update: Record<string, unknown>) => {
        this.handleUpdate(update);
      });

      const authState = await this.client.invoke({ _: 'getAuthorizationState' });
      await this.handleAuthState(authState);
      return this.status;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.log('TDLib:ERR', `Init failed: ${msg}`);
      this.setStatus({ state: 'error', message: `TDLib failed to initialize: ${msg}` });
      return this.status;
    }
  }

  private handleUpdate(update: Record<string, unknown>): void {
    if (update._ === 'updateAuthorizationState' && update.authorization_state) {
      void this.handleAuthState(update.authorization_state as Record<string, unknown>);
    } else if (update._ === 'updateFile' && update.file) {
      this.emit('file-update', update.file as TdFileInfo);
    }
  }

  private async handleAuthState(stateObj: Record<string, unknown>): Promise<void> {
    const kind = stateObj._ as string;
    this.logger.log('TDLib:Auth', kind);
    switch (kind) {
      case 'authorizationStateWaitPhoneNumber':
        this.setStatus({ state: 'wait_phone', message: 'Enter your phone number (with country code, e.g. +1234567890).' });
        break;
      case 'authorizationStateWaitCode':
        this.setStatus({ state: 'wait_code', message: 'Enter the verification code sent to your Telegram app.' });
        break;
      case 'authorizationStateWaitPassword':
        this.setStatus({ state: 'wait_password', message: 'Enter your two-step verification password.' });
        break;
      case 'authorizationStateReady':
        try {
          const me = await this.client.invoke({ _: 'getMe' });
          this.setStatus({
            state: 'ready',
            user: {
              id: me.id,
              firstName: me.first_name || 'User',
              lastName: me.last_name || '',
              username: me.username || '',
              phone: me.phone_number || ''
            }
          });
        } catch {
          this.setStatus({ state: 'ready' });
        }
        break;
      case 'authorizationStateClosed':
        this.setStatus({ state: 'closed', message: 'Telegram session closed.' });
        break;
      default:
        break;
    }
  }

  async sendPhone(phoneNumber: string): Promise<AuthStatus> {
    if (!this.client) throw new Error('TDLib is not initialized');
    await this.client.invoke({ _: 'setAuthenticationPhoneNumber', phone_number: phoneNumber.trim() });
    return this.status;
  }

  async sendCode(code: string): Promise<AuthStatus> {
    if (!this.client) throw new Error('TDLib is not initialized');
    await this.client.invoke({ _: 'checkAuthenticationCode', code: code.trim() });
    return this.status;
  }

  async sendPassword(password: string): Promise<AuthStatus> {
    if (!this.client) throw new Error('TDLib is not initialized');
    await this.client.invoke({ _: 'checkAuthenticationPassword', password });
    return this.status;
  }

  async logout(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.invoke({ _: 'logOut' });
    } catch (err) {
      this.logger.log('TDLib:ERR', `Logout error: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.setStatus({ state: 'closed', message: 'Logged out of Telegram.' });
  }

  async close(): Promise<void> {
    if (this.client) {
      try {
        await this.client.close();
      } catch {
        // Ignore close errors
      }
      this.client = null;
    }
  }

  async listChannels(): Promise<MediaItem[]> {
    if (!this.client || this.status.state !== 'ready') return [];
    const res = await this.client.invoke({ _: 'getChats', limit: 200 });
    const chatIds: number[] = res.chat_ids || [];
    const items: MediaItem[] = [];

    for (const chatId of chatIds) {
      try {
        const chat = await this.client.invoke({ _: 'getChat', chat_id: chatId });
        let isForum = false;
        if (chat.type?._ === 'chatTypeSupergroup' && chat.type.supergroup_id) {
          try {
            const sg = await this.client.invoke({
              _: 'getSupergroup',
              supergroup_id: chat.type.supergroup_id
            });
            isForum = Boolean(sg.is_forum);
          } catch {
            // Ignore supergroup lookup errors
          }
        }
        items.push({
          id: String(chat.id),
          title: chat.title || `Chat ${chat.id}`,
          posterUrl: '',
          year: isForum ? 'Forum Topics' : 'Telegram',
          rating: chat.type?._ === 'chatTypeSupergroup' ? (isForum ? 'Forum' : 'Channel') : 'Chat',
          overview: `Chat ID: ${chat.id}`,
          type: 'channel',
          chatId: chat.id,
          isForum
        });
      } catch {
        // Skip inaccessible chats
      }
    }
    return items;
  }

  async getForumTopics(chatId: number): Promise<MediaItem[]> {
    if (!this.client || this.status.state !== 'ready') return [];
    try {
      const res = await this.client.invoke({
        _: 'getForumTopics',
        chat_id: chatId,
        query: '',
        offset_date: 0,
        offset_message_id: 0,
        offset_message_thread_id: 0,
        limit: 100
      });
      const topics: AnyTdClient[] = res.topics || [];
      return topics.map((t) => ({
        id: `topic_${chatId}_${t.info?.message_thread_id || 0}`,
        title: t.info?.name || 'Topic',
        posterUrl: '',
        year: 'Topic',
        rating: `${t.unread_count || 0} unread`,
        overview: `Thread ID: ${t.info?.message_thread_id || 0}`,
        type: 'topic',
        chatId,
        topicId: t.info?.message_thread_id || 0
      }));
    } catch (err) {
      this.logger.log('TDLib:Topic', `No topics for ${chatId}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  private extractVideosFromMessages(chatId: number, messages: AnyTdClient[]): TelegramVideoPart[] {
    const videos: TelegramVideoPart[] = [];
    for (const msg of messages) {
      const content = msg.content;
      if (!content) continue;

      if (content._ === 'messageVideo' && content.video) {
        const v = content.video;
        const fileName = v.file_name || `video_${msg.id}.mp4`;
        const file = v.video;
        const fileSize = file?.size || file?.expected_size || 0;
        videos.push({
          messageId: msg.id,
          chatId,
          fileName,
          fileSize,
          duration: v.duration || 0,
          fileId: file?.id || 0,
          mimeType: v.mime_type || 'video/mp4',
          thumbnailFileId: v.thumbnail?.file?.id,
          caption: content.caption?.text || ''
        });
      } else if (content._ === 'messageDocument' && content.document) {
        const d = content.document;
        const fileName = d.file_name || `file_${msg.id}`;
        const mime = d.mime_type || '';
        const isVideoDoc =
          mime.startsWith('video/') ||
          /\.(mkv|mp4|avi|webm|mov|m4v|ts)$/i.test(fileName) ||
          isZipArchiveFilename(fileName, mime);
        if (!isVideoDoc) continue;
        const file = d.document;
        const fileSize = file?.size || file?.expected_size || 0;
        videos.push({
          messageId: msg.id,
          chatId,
          fileName,
          fileSize,
          duration: 0,
          fileId: file?.id || 0,
          mimeType: mime || 'application/octet-stream',
          thumbnailFileId: d.thumbnail?.file?.id,
          caption: content.caption?.text || ''
        });
      }
    }
    return videos;
  }

  private mapGroupedToMediaItems(
    chatId: number,
    videos: TelegramVideoPart[],
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): MediaItem[] {
    const grouped = groupTelegramVideos(videos);
    return grouped.map((g) => {
      const first = g.parts[0];
      const totalSize = g.parts.reduce((acc, p) => acc + (p.fileSize || 0), 0);
      const isZip = isZipArchiveFilename(first.fileName, first.mimeType);
      const thumbUrl = first.thumbnailFileId ? thumbnailUrlBuilder(first.thumbnailFileId) : '';

      if (g.isGroup) {
        const mergedUrl =
          !isZip && mergedUrlBuilder
            ? mergedUrlBuilder(g.parts, g.baseName)
            : streamUrlBuilder(first.fileId, first.fileName, first.fileSize);
        return {
          id: `group_${chatId}_${g.baseName}`,
          title: g.baseName,
          posterUrl: thumbUrl,
          year: formatFileSize(totalSize),
          rating: isZip ? `Archive (${g.parts.length} parts)` : `Split Pack (${g.parts.length} parts)`,
          overview: first.caption || `${g.parts.length} grouped parts`,
          type: 'telegram_media',
          originalFileName: g.baseName,
          fileSize: totalSize,
          mimeType: first.mimeType,
          chatId,
          messageId: first.messageId,
          fileId: first.fileId,
          streamUrl: mergedUrl,
          parts: g.parts
        };
      }

      const streamUrl =
        isZip && zipUrlBuilder
          ? zipUrlBuilder(first.fileId, first.fileName, first.fileSize)
          : streamUrlBuilder(first.fileId, first.fileName, first.fileSize);

      return {
        id: `single_${chatId}_${first.messageId}`,
        title: first.fileName,
        posterUrl: thumbUrl,
        year: formatFileSize(first.fileSize),
        rating: isZip ? 'Archive' : 'Video',
        overview: first.caption || first.fileName,
        type: 'telegram_media',
        originalFileName: first.fileName,
        fileSize: first.fileSize,
        mimeType: first.mimeType,
        chatId,
        messageId: first.messageId,
        fileId: first.fileId,
        streamUrl
      };
    });
  }

  async fetchChannelMedia(
    chatId: number,
    fromMessageId = 0,
    limit = 60,
    topicId = 0,
    query = '',
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }> {
    if (!this.client || this.status.state !== 'ready') {
      return { items: [], lastMessageId: 0, hasMore: false };
    }

    let messages: AnyTdClient[] = [];
    if (query.trim() || topicId > 0) {
      try {
        const res = await this.client.invoke({
          _: 'searchChatMessages',
          chat_id: chatId,
          query: query.trim(),
          from_message_id: fromMessageId,
          offset: 0,
          limit,
          filter: { _: 'searchMessagesFilterEmpty' },
          message_thread_id: topicId > 0 ? topicId : 0
        });
        messages = res.messages || [];
      } catch (err) {
        this.logger.log('TDLib:Search', `searchChatMessages fallback for chat=${chatId}: ${err instanceof Error ? err.message : String(err)}`);
        const res = await this.client.invoke({
          _: 'getChatHistory',
          chat_id: chatId,
          from_message_id: fromMessageId,
          offset: 0,
          limit,
          only_local: false
        });
        messages = res.messages || [];
      }
    } else {
      const res = await this.client.invoke({
        _: 'getChatHistory',
        chat_id: chatId,
        from_message_id: fromMessageId,
        offset: 0,
        limit,
        only_local: false
      });
      messages = res.messages || [];
    }

    const videos = this.extractVideosFromMessages(chatId, messages);
    const items = this.mapGroupedToMediaItems(
      chatId,
      videos,
      thumbnailUrlBuilder,
      streamUrlBuilder,
      mergedUrlBuilder,
      zipUrlBuilder
    );

    const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : 0;
    return {
      items,
      lastMessageId,
      hasMore: messages.length >= limit && lastMessageId > 0
    };
  }

  async searchMonitoredChannels(
    monitoredChannelIds: string[],
    title: string,
    year: string | undefined,
    season: number | undefined,
    episode: number | undefined,
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): Promise<StreamMatch[]> {
    if (!this.client || this.status.state !== 'ready') return [];
    const allChannels = await this.listChannels();
    const targetChannels =
      monitoredChannelIds.length > 0
        ? allChannels.filter((c) => monitoredChannelIds.includes(c.id))
        : allChannels.slice(0, 15);

    const cleanQuery = title.replace(/[^a-zA-Z0-9\s]/g, ' ').trim();
    const candidates: Array<{ item: MediaItem; channelTitle: string }> = [];

    this.logger.log('Matcher', `Searching "${cleanQuery}" across ${targetChannels.length} channels`);

    for (const ch of targetChannels) {
      if (!ch.chatId) continue;
      try {
        const res = await this.fetchChannelMedia(
          ch.chatId,
          0,
          40,
          0,
          cleanQuery,
          thumbnailUrlBuilder,
          streamUrlBuilder,
          mergedUrlBuilder,
          zipUrlBuilder
        );
        for (const it of res.items) {
          candidates.push({ item: it, channelTitle: ch.title });
        }
      } catch {
        // Skip channel errors
      }
    }

    return rankStreamMatches(candidates, title, year, season, episode);
  }

  async getFile(fileId: number): Promise<TdFileInfo> {
    if (!this.client) throw new Error('TDLib is not initialized');
    return await this.client.invoke({ _: 'getFile', file_id: fileId });
  }

  async downloadFileChunk(
    fileId: number,
    offset: number,
    limit: number,
    priority = 32,
    synchronous = true
  ): Promise<TdFileInfo> {
    if (!this.client) throw new Error('TDLib is not initialized');
    return await this.client.invoke({
      _: 'downloadFile',
      file_id: fileId,
      priority,
      offset,
      limit,
      synchronous
    });
  }

  async cancelDownloadFile(fileId: number): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.invoke({ _: 'cancelDownloadFile', file_id: fileId, only_if_pending: false });
    } catch {
      // Ignore cancel errors
    }
  }

  async clearCache(): Promise<{ freedBytes: number }> {
    if (this.client && this.status.state === 'ready') {
      try {
        const stats = await this.client.invoke({
          _: 'optimizeStorage',
          size: 0,
          ttl: 0,
          count: 0,
          immunity_delay: 0,
          file_types: [],
          chat_ids: [],
          exclude_chat_ids: [],
          return_deleted_file_statistics: true,
          chat_limit: 0
        });
        const freed = stats?.size || 0;
        this.logger.log('TDLib:Cache', `Cleared ${freed} bytes via optimizeStorage`);
        return { freedBytes: freed };
      } catch (err) {
        this.logger.log('TDLib:Cache', `optimizeStorage failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { freedBytes: 0 };
  }
}
