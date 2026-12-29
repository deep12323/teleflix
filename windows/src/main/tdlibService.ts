import path from 'path';
import fs from 'fs';
import { EventEmitter } from 'events';
import { app } from 'electron';
import { AuthStatus, MediaItem, StreamMatch, TelegramVideoPart } from './types';
import { formatFileSize, groupTelegramVideos, isZipArchiveFilename } from './mediaParser';
import { buildMovieQueries, buildSeriesQueries, rankStreamMatches } from './telegramSearchMatcher';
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
  private cachedChannels: MediaItem[] = [];
  private cachedChannelsAt = 0;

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
        applicationVersion: '1.0.47'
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

  private async loadAllChatsInList(listType: 'chatListMain' | 'chatListArchive'): Promise<number[]> {
    const chatList = { _: listType };
    for (let i = 0; i < 10; i++) {
      try {
        await this.client.invoke({ _: 'loadChats', chat_list: chatList, limit: 100 });
      } catch {
        // TDLib throws 404 when all chats in this list are loaded
        break;
      }
    }
    try {
      const res = await this.client.invoke({ _: 'getChats', chat_list: chatList, limit: 500 });
      return (res.chat_ids as number[]) || [];
    } catch {
      return [];
    }
  }

  async listChannels(thumbnailUrlBuilder?: (fileId: number) => string): Promise<MediaItem[]> {
    if (!this.client || this.status.state !== 'ready') return [];
    const mainIds = await this.loadAllChatsInList('chatListMain');
    const archiveIds = await this.loadAllChatsInList('chatListArchive');
    const archiveSet = new Set(archiveIds);
    const allIds = Array.from(new Set([...mainIds, ...archiveIds]));
    const items: MediaItem[] = [];

    for (const chatId of allIds) {
      try {
        const chat = await this.client.invoke({ _: 'getChat', chat_id: chatId });
        const isArchived = archiveSet.has(chatId);
        let isForum = false;
        let kindLabel = 'Chat';

        if (chat.type?._ === 'chatTypeSupergroup') {
          if (chat.type.is_channel) {
            kindLabel = 'Channel';
          } else {
            kindLabel = 'Group';
          }
          if (chat.type.supergroup_id) {
            try {
              const sg = await this.client.invoke({
                _: 'getSupergroup',
                supergroup_id: chat.type.supergroup_id
              });
              isForum = Boolean(sg.is_forum);
              if (isForum) kindLabel = 'Forum';
              else if (sg.is_channel) kindLabel = 'Channel';
            } catch {
              // Ignore supergroup lookup errors
            }
          }
        } else if (chat.type?._ === 'chatTypeBasicGroup') {
          kindLabel = 'Group';
        } else if (chat.type?._ === 'chatTypePrivate' && chat.type.user_id) {
          try {
            const u = await this.client.invoke({ _: 'getUser', user_id: chat.type.user_id });
            if (u.type?._ === 'userTypeBot') kindLabel = 'Bot';
          } catch {
            // Keep default 'Chat'
          }
        }

        const photoId = chat.photo?.small?.id || 0;
        const posterUrl = photoId && thumbnailUrlBuilder ? thumbnailUrlBuilder(photoId) : '';

        const badge = isArchived ? `Archived • ${kindLabel}` : kindLabel;
        items.push({
          id: String(chat.id),
          title: chat.title || `Chat ${chat.id}`,
          posterUrl,
          year: isForum ? 'Forum Topics' : isArchived ? 'Archived' : 'Telegram',
          rating: badge,
          overview: `Chat ID: ${chat.id}`,
          type: 'channel',
          chatId: chat.id,
          isForum
        });
      } catch {
        // Skip inaccessible chats
      }
    }
    this.logger.log('TDLib', `Loaded ${items.length} total chats (${mainIds.length} main, ${archiveIds.length} archive)`);
    this.cachedChannels = items;
    this.cachedChannelsAt = Date.now();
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
      this.logger.log('TDLib:Topic', `Loaded ${topics.length} topics for chat=${chatId}`);
      return topics.map((t) => {
        const tid = t.info?.forum_topic_id || t.info?.message_thread_id || 0;
        return {
          id: `topic_${chatId}_${tid}`,
          title: t.info?.name || 'Topic',
          posterUrl: '',
          year: 'Topic',
          rating: `${t.unread_count || 0} unread`,
          overview: `Topic ID: ${tid}`,
          type: 'topic',
          chatId,
          topicId: tid
        };
      });
    } catch (err) {
      this.logger.log('TDLib:Topic', `No topics for ${chatId}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  private resolveDisplayName(fileName: string | undefined, caption: string | undefined, defaultExt: string): string {
    const genericNames = new Set([
      'default_name.mkv', 'default_name.mp4', 'video.mp4', 'video.mkv',
      'file.mp4', 'file.mkv', 'audio.mp3', 'document', ''
    ]);
    const clean = (fileName || '').trim();
    if (clean && !genericNames.has(clean.toLowerCase())) {
      return clean;
    }
    const firstLine = (caption || '').split(/\r?\n/)[0]?.trim() || '';
    if (firstLine) {
      const safe = firstLine.replace(/[<>:"/\\|?*]/g, '').trim().slice(0, 120);
      if (safe) {
        return /\.[a-z0-9]{2,5}$/i.test(safe) ? safe : `${safe}.${defaultExt}`;
      }
    }
    return clean || `Unnamed_Media.${defaultExt}`;
  }

  private extractVideosFromMessages(chatId: number, messages: AnyTdClient[]): TelegramVideoPart[] {
    const videos: TelegramVideoPart[] = [];
    for (const msg of messages) {
      const content = msg.content;
      if (!content) continue;

      if (content._ === 'messageVideo' && content.video) {
        const v = content.video;
        const caption = content.caption?.text || '';
        const fileName = this.resolveDisplayName(v.file_name, caption, 'mp4');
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
          caption
        });
      } else if (content._ === 'messageDocument' && content.document) {
        const d = content.document;
        const caption = content.caption?.text || '';
        const fileName = this.resolveDisplayName(d.file_name, caption, 'mkv');
        const mime = (d.mime_type || '').toLowerCase();
        const isVideoDoc =
          mime.startsWith('video/') ||
          mime.includes('matroska') ||
          /\.(mkv|mp4|avi|mov|flv|wmv|webm|m4v|3gp|ts|m2ts|vob)$/i.test(fileName) ||
          isZipArchiveFilename(fileName, mime);
        const isAudioDoc =
          mime.startsWith('audio/') ||
          /\.(mp3|flac|aac|ogg|opus|wav|wma|m4a|alac|aiff|ape|wv)$/i.test(fileName);
        if (!isVideoDoc && !isAudioDoc) continue;
        const file = d.document;
        const fileSize = file?.size || file?.expected_size || 0;
        videos.push({
          messageId: msg.id,
          chatId,
          fileName,
          fileSize,
          duration: 0,
          fileId: file?.id || 0,
          mimeType: mime || (isAudioDoc ? 'audio/mpeg' : 'application/octet-stream'),
          thumbnailFileId: d.thumbnail?.file?.id,
          caption
        });
      } else if (content._ === 'messageAudio' && content.audio) {
        const a = content.audio;
        const title = (a.title || '').trim();
        const performer = (a.performer || '').trim();
        const rawName =
          title && performer
            ? `${performer} - ${title}`
            : title
            ? title
            : (a.file_name || '').trim() || `Audio_${msg.id}`;
        const mime = (a.mime_type || 'audio/mpeg').toLowerCase();
        let displayName = rawName;
        if (!displayName.includes('.')) {
          const subtype = mime.includes('/') ? mime.split('/')[1] : 'mp3';
          const ext = subtype === 'mpeg' ? 'mp3' : subtype === 'x-flac' ? 'flac' : subtype || 'mp3';
          displayName = `${displayName}.${ext}`;
        }
        const file = a.audio;
        const fileSize = file?.size || file?.expected_size || 0;
        videos.push({
          messageId: msg.id,
          chatId,
          fileName: displayName,
          fileSize,
          duration: a.duration || 0,
          fileId: file?.id || 0,
          mimeType: mime,
          thumbnailFileId: a.album_cover_thumbnail?.file?.id,
          caption: content.caption?.text || ''
        });
      }
    }
    return videos;
  }

  private dedupeByNameAndSize(videos: TelegramVideoPart[], seen = new Set<string>()): TelegramVideoPart[] {
    const out: TelegramVideoPart[] = [];
    for (const v of videos) {
      const key = `${v.fileName}__${v.fileSize}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(v);
    }
    return out;
  }

  private mapGroupedToMediaItems(
    chatId: number,
    videos: TelegramVideoPart[],
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): MediaItem[] {
    const uniqueVideos = this.dedupeByNameAndSize(videos);
    const grouped = groupTelegramVideos(uniqueVideos);
    return grouped.map((g) => {
      const first = g.parts[0];
      const totalSize = g.parts.reduce((acc, p) => acc + (p.fileSize || 0), 0);
      const isZip = isZipArchiveFilename(first.fileName, first.mimeType);
      const thumbUrl = first.thumbnailFileId ? thumbnailUrlBuilder(first.thumbnailFileId) : '';

      if (g.isGroup) {
        const mergedUrl = mergedUrlBuilder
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

  private async fetchRawMessagesBatch(
    chatId: number,
    fromMessageId: number,
    batchLimit: number,
    topicId: number,
    query: string
  ): Promise<AnyTdClient[]> {
    const trimmedQuery = query.trim();

    // 1. Inside a Forum Topic (TDLib 1.8.56+ uses topic_id; older uses message_thread_id / getMessageThreadHistory)
    if (topicId > 0) {
      try {
        const res = await this.client.invoke({
          _: 'searchChatMessages',
          chat_id: chatId,
          topic_id: { _: 'messageTopicForum', forum_topic_id: topicId },
          query: trimmedQuery,
          from_message_id: fromMessageId,
          offset: 0,
          limit: batchLimit,
          filter: { _: 'searchMessagesFilterEmpty' }
        });
        const msgs = res.messages || [];
        if (msgs.length > 0 || fromMessageId > 0) return msgs;
      } catch (err) {
        this.logger.log('TDLib:Topic', `topic_id searchChatMessages fallback: ${err instanceof Error ? err.message : String(err)}`);
      }

      try {
        const res = await this.client.invoke({
          _: 'getMessageThreadHistory',
          chat_id: chatId,
          message_id: topicId,
          from_message_id: fromMessageId,
          offset: 0,
          limit: batchLimit
        });
        const msgs = res.messages || [];
        if (msgs.length > 0 || fromMessageId > 0) return msgs;
      } catch (err) {
        this.logger.log('TDLib:Topic', `getMessageThreadHistory fallback: ${err instanceof Error ? err.message : String(err)}`);
      }

      try {
        const res = await this.client.invoke({
          _: 'searchChatMessages',
          chat_id: chatId,
          query: trimmedQuery,
          from_message_id: fromMessageId,
          offset: 0,
          limit: batchLimit,
          filter: { _: 'searchMessagesFilterEmpty' },
          message_thread_id: topicId
        });
        return res.messages || [];
      } catch (err) {
        this.logger.log('TDLib:Topic', `legacy message_thread_id failed: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      }
    }

    // 2. Search query inside a channel (compatible with TDLib 1.8.73 — omit message_thread_id!)
    if (trimmedQuery) {
      const res = await this.client.invoke({
        _: 'searchChatMessages',
        chat_id: chatId,
        query: trimmedQuery,
        from_message_id: fromMessageId,
        offset: 0,
        limit: batchLimit,
        filter: { _: 'searchMessagesFilterEmpty' }
      });
      return res.messages || [];
    }

    // 3. Regular channel browsing
    const res = await this.client.invoke({
      _: 'getChatHistory',
      chat_id: chatId,
      from_message_id: fromMessageId,
      offset: 0,
      limit: batchLimit,
      only_local: false
    });
    return res.messages || [];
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

    const collectedVideos: TelegramVideoPart[] = [];
    let cursor = fromMessageId;
    let hasMore = true;
    const maxBatches = query.trim() ? 3 : 6;
    const targetVideos = query.trim() ? 40 : 28;
    const seenMsgIds = new Set<number>();

    for (let batch = 0; batch < maxBatches; batch++) {
      let messages: AnyTdClient[] = [];
      try {
        messages = await this.fetchRawMessagesBatch(chatId, cursor, Math.max(limit, 80), topicId, query);
      } catch (err) {
        this.logger.log('TDLib:Fetch', `chat=${chatId} batch=${batch} failed: ${err instanceof Error ? err.message : String(err)}`);
        hasMore = false;
        break;
      }

      if (messages.length === 0) {
        hasMore = false;
        break;
      }

      const fresh = messages.filter((m) => {
        if (seenMsgIds.has(m.id)) return false;
        seenMsgIds.add(m.id);
        return true;
      });
      if (fresh.length === 0) {
        hasMore = false;
        break;
      }

      const nextCursor = messages[messages.length - 1].id;
      if (!nextCursor || nextCursor === cursor) {
        hasMore = false;
        break;
      }
      cursor = nextCursor;

      const vids = this.extractVideosFromMessages(chatId, fresh);
      collectedVideos.push(...vids);

      if (collectedVideos.length >= targetVideos) {
        break;
      }
    }

    const items = this.mapGroupedToMediaItems(
      chatId,
      collectedVideos,
      thumbnailUrlBuilder,
      streamUrlBuilder,
      mergedUrlBuilder,
      zipUrlBuilder
    );

    this.logger.log(
      'TDLib:Fetch',
      `chat=${chatId} topic=${topicId} q="${query}" -> ${items.length} media items (${collectedVideos.length} raw videos), hasMore=${hasMore}`
    );

    return {
      items,
      lastMessageId: cursor,
      hasMore
    };
  }

  async fetchPinnedMedia(
    chatId: number,
    topicId = 0,
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): Promise<MediaItem[]> {
    if (!this.client || this.status.state !== 'ready') return [];
    const seen = new Set<number>();
    const rawVideos: TelegramVideoPart[] = [];

    try {
      const req: Record<string, unknown> = {
        _: 'searchChatMessages',
        chat_id: chatId,
        query: '',
        from_message_id: 0,
        offset: 0,
        limit: 100,
        filter: { _: 'searchMessagesFilterPinned' }
      };
      if (topicId > 0) req.topic_id = { _: 'messageTopicForum', forum_topic_id: topicId };
      const res = await this.client.invoke(req);
      for (const m of (res.messages as AnyTdClient[]) || []) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          rawVideos.push(...this.extractVideosFromMessages(chatId, [m]));
        }
      }
    } catch (err) {
      this.logger.log('TDLib:Pinned', `searchChatMessages pinned error: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      const msg = await this.client.invoke({ _: 'getChatPinnedMessage', chat_id: chatId });
      if (msg?.id && !seen.has(msg.id)) {
        seen.add(msg.id);
        rawVideos.push(...this.extractVideosFromMessages(chatId, [msg]));
      }
    } catch {
      // Ignore if no pinned message
    }

    return this.mapGroupedToMediaItems(
      chatId,
      rawVideos,
      thumbnailUrlBuilder,
      streamUrlBuilder,
      mergedUrlBuilder,
      zipUrlBuilder
    );
  }

  async fetchFromBeginning(
    chatId: number,
    topicId = 0,
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }> {
    if (!this.client || this.status.state !== 'ready') {
      return { items: [], lastMessageId: 0, hasMore: false };
    }

    let messages: AnyTdClient[] = [];
    try {
      if (topicId > 0) {
        const res = await this.client.invoke({
          _: 'searchChatMessages',
          chat_id: chatId,
          topic_id: { _: 'messageTopicForum', forum_topic_id: topicId },
          query: '',
          from_message_id: 1,
          offset: -99,
          limit: 100,
          filter: { _: 'searchMessagesFilterEmpty' }
        });
        messages = res.messages || [];
      } else {
        const res = await this.client.invoke({
          _: 'getChatHistory',
          chat_id: chatId,
          from_message_id: 1,
          offset: -99,
          limit: 100,
          only_local: false
        });
        messages = res.messages || [];
      }
    } catch (err) {
      this.logger.log('TDLib:Beginning', `chat=${chatId} error: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Oldest-first order
    const oldestFirst = [...messages].reverse();
    const videos = this.extractVideosFromMessages(chatId, oldestFirst);
    const items = this.mapGroupedToMediaItems(
      chatId,
      videos,
      thumbnailUrlBuilder,
      streamUrlBuilder,
      mergedUrlBuilder,
      zipUrlBuilder
    );
    const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : 0;
    this.logger.log('TDLib:Beginning', `chat=${chatId} topic=${topicId} -> ${items.length} media items`);
    return { items, lastMessageId, hasMore: false };
  }

  async fetchMediaAroundMessage(
    chatId: number,
    targetMsgId: number,
    topicId = 0,
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): Promise<{ items: MediaItem[]; lastMessageId: number; hasMore: boolean }> {
    if (!this.client || this.status.state !== 'ready' || !targetMsgId) {
      return { items: [], lastMessageId: 0, hasMore: false };
    }

    let messages: AnyTdClient[] = [];
    try {
      if (topicId > 0) {
        const res = await this.client.invoke({
          _: 'searchChatMessages',
          chat_id: chatId,
          topic_id: { _: 'messageTopicForum', forum_topic_id: topicId },
          query: '',
          from_message_id: targetMsgId,
          offset: -50,
          limit: 100,
          filter: { _: 'searchMessagesFilterEmpty' }
        });
        messages = res.messages || [];
      } else {
        const res = await this.client.invoke({
          _: 'getChatHistory',
          chat_id: chatId,
          from_message_id: targetMsgId,
          offset: -50,
          limit: 100,
          only_local: false
        });
        messages = res.messages || [];
      }
    } catch (err) {
      this.logger.log(
        'TDLib:Pinned',
        `fetchMediaAroundMessage(${chatId}, ${targetMsgId}) error: ${err instanceof Error ? err.message : String(err)}`,
        true
      );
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
    this.logger.log('TDLib:Pinned', `around msg=${targetMsgId} chat=${chatId} -> ${items.length} media items`);
    return { items, lastMessageId, hasMore: lastMessageId > 0 };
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

    // 1. Exact same query generation as Android TdlibManager.kt
    const isSeries = season != null && episode != null;
    const effYearStr = isSeries ? undefined : year;
    const yearNum = effYearStr?.match(/\b(19|20)\d{2}\b/)?.[0];
    const queries = isSeries
      ? buildSeriesQueries(title, season, episode)
      : buildMovieQueries(title, yearNum ? parseInt(yearNum, 10) : undefined);

    this.logger.log('Matcher', `Global TDLib searchMessages: ${JSON.stringify(queries)}`);

    // 2. Exact same global parallel search as Android TelegramRepository.searchVideoMessages
    // Uses TdApi.SearchMessages (chatList: null) across ALL chats/channels/topics/archive + all 3 filters!
    const filters: Array<string | null> = [
      null,
      'searchMessagesFilterVideo',
      'searchMessagesFilterDocument'
    ];
    const seenMsgKeys = new Set<string>();
    const rawVideos: TelegramVideoPart[] = [];

    const globalTasks = queries.flatMap((q) =>
      filters.map(async (filterType) => {
        try {
          const req: Record<string, unknown> = {
            _: 'searchMessages',
            chat_list: null,
            query: q,
            offset: '',
            limit: 100
          };
          if (filterType) req.filter = { _: filterType };
          const res = await this.client.invoke(req);
          const msgs: AnyTdClient[] = res.messages || [];
          for (const msg of msgs) {
            const chatId = msg.chat_id || 0;
            const key = `${chatId}_${msg.id}`;
            if (seenMsgKeys.has(key)) continue;
            seenMsgKeys.add(key);
            rawVideos.push(...this.extractVideosFromMessages(chatId, [msg]));
          }
        } catch (err) {
          this.logger.log('Matcher:ERR', `searchMessages(${filterType || 'default'}, q="${q}"): ${err instanceof Error ? err.message : String(err)}`);
        }
      })
    );

    await Promise.all(globalTasks);

    // 3. Also search explicitly monitored channels in case any weren't returned by global search
    const allChannels =
      this.cachedChannels.length > 0 && Date.now() - this.cachedChannelsAt < 60_000
        ? this.cachedChannels
        : await this.listChannels();
    const chatTitleMap = new Map<string, string>();
    for (const ch of allChannels) chatTitleMap.set(ch.id, ch.title);

    if (monitoredChannelIds.length > 0) {
      const monitored = allChannels.filter((c) => monitoredChannelIds.includes(c.id));
      const chTasks = monitored.flatMap((ch) => {
        if (!ch.chatId) return [];
        const chatId = ch.chatId;
        return queries.slice(0, 3).map(async (q) => {
          for (const filterType of filters) {
            try {
              const req: Record<string, unknown> = {
                _: 'searchChatMessages',
                chat_id: chatId,
                query: q,
                from_message_id: 0,
                offset: 0,
                limit: 100
              };
              if (filterType) req.filter = { _: filterType };
              const res = await this.client.invoke(req);
              const msgs: AnyTdClient[] = res.messages || [];
              for (const msg of msgs) {
                const key = `${chatId}_${msg.id}`;
                if (seenMsgKeys.has(key)) continue;
                seenMsgKeys.add(key);
                rawVideos.push(...this.extractVideosFromMessages(chatId, [msg]));
              }
            } catch {
              // Ignore per-channel errors
            }
          }
        });
      });
      await Promise.all(chTasks);
    }

    // 4. Deduplicate by (fileName, fileSize) across all chats (matching Android), group per-chat, and score
    const seenFileKeys = new Set<string>();
    const videosByChat = new Map<number, TelegramVideoPart[]>();
    for (const v of this.dedupeByNameAndSize(rawVideos, seenFileKeys)) {
      if (!videosByChat.has(v.chatId)) videosByChat.set(v.chatId, []);
      videosByChat.get(v.chatId)!.push(v);
    }

    const candidates: Array<{ item: MediaItem; channelTitle: string }> = [];
    for (const [chatId, vids] of videosByChat.entries()) {
      const mapped = this.mapGroupedToMediaItems(
        chatId,
        vids,
        thumbnailUrlBuilder,
        streamUrlBuilder,
        mergedUrlBuilder,
        zipUrlBuilder
      );
      let chTitle = chatTitleMap.get(String(chatId)) || '';
      if (!chTitle) {
        try {
          const chat = await this.client.invoke({ _: 'getChat', chat_id: chatId });
          chTitle = (chat.title as string) || `Chat ${chatId}`;
          chatTitleMap.set(String(chatId), chTitle);
        } catch {
          chTitle = `Chat ${chatId}`;
        }
      }
      for (const it of mapped) {
        candidates.push({ item: it, channelTitle: chTitle });
      }
    }

    const ranked = rankStreamMatches(candidates, title, effYearStr, season, episode);
    this.logger.log('Matcher', `Global search found ${rawVideos.length} raw files -> ${candidates.length} grouped -> ${ranked.length} matches for "${title}"`);
    return ranked;
  }

  /**
   * Direct global + monitored-channel media search matching Android's
   * SearchActivity -> TelegramRepository.searchVideoMessages(query, includeAudio = true).
   * Returns ALL matching videos, archives, and audio files without score filtering.
   */
  async searchMedia(
    monitoredChannelIds: string[],
    query: string,
    includeAudio = true,
    thumbnailUrlBuilder: (fileId: number) => string,
    streamUrlBuilder: (fileId: number, fileName: string, fileSize: number) => string,
    mergedUrlBuilder?: (parts: TelegramVideoPart[], baseName: string) => string,
    zipUrlBuilder?: (fileId: number, fileName: string, fileSize: number) => string
  ): Promise<MediaItem[]> {
    if (!this.client || this.status.state !== 'ready' || !query.trim()) {
      return [];
    }

    const q = query.trim();
    const filters: Array<string | null> = [
      null,
      'searchMessagesFilterVideo',
      'searchMessagesFilterDocument'
    ];
    if (includeAudio) {
      filters.push('searchMessagesFilterAudio');
    }

    const seenMsgKeys = new Set<string>();
    const rawVideos: TelegramVideoPart[] = [];

    // 1. Global search across ALL chats/channels/topics/archive with all filters (limit 100 each)
    const globalTasks = filters.map(async (filterType) => {
      try {
        const req: Record<string, unknown> = {
          _: 'searchMessages',
          chat_list: null,
          query: q,
          offset: '',
          limit: 100
        };
        if (filterType) req.filter = { _: filterType };
        const res = await this.client.invoke(req);
        const msgs: AnyTdClient[] = res.messages || [];
        for (const msg of msgs) {
          const chatId = msg.chat_id || 0;
          const key = `${chatId}_${msg.id}`;
          if (seenMsgKeys.has(key)) continue;
          seenMsgKeys.add(key);
          rawVideos.push(...this.extractVideosFromMessages(chatId, [msg]));
        }
      } catch (err) {
        this.logger.log(
          'Search:ERR',
          `searchMessages(${filterType || 'default'}, q="${q}"): ${err instanceof Error ? err.message : String(err)}`,
          true
        );
      }
    });
    await Promise.all(globalTasks);

    // 2. Explicitly search monitored channels directly across all filters (matches Android)
    const allChannels =
      this.cachedChannels.length > 0 && Date.now() - this.cachedChannelsAt < 60_000
        ? this.cachedChannels
        : await this.listChannels();
    if (monitoredChannelIds.length > 0) {
      const monitored = allChannels.filter((c) => monitoredChannelIds.includes(c.id));
      const chTasks = monitored.flatMap((ch) => {
        if (!ch.chatId) return [];
        const chatId = ch.chatId;
        return filters.map(async (filterType) => {
          try {
            const req: Record<string, unknown> = {
              _: 'searchChatMessages',
              chat_id: chatId,
              query: q,
              from_message_id: 0,
              offset: 0,
              limit: 100
            };
            if (filterType) req.filter = { _: filterType };
            const res = await this.client.invoke(req);
            const msgs: AnyTdClient[] = res.messages || [];
            for (const msg of msgs) {
              const key = `${chatId}_${msg.id}`;
              if (seenMsgKeys.has(key)) continue;
              seenMsgKeys.add(key);
              rawVideos.push(...this.extractVideosFromMessages(chatId, [msg]));
            }
          } catch {
            // Ignore per-channel errors
          }
        });
      });
      await Promise.all(chTasks);
    }

    // 3. Deduplicate by (fileName, fileSize) like Android and group split packs per chat
    const seenFileKeys = new Set<string>();
    const videosByChat = new Map<number, TelegramVideoPart[]>();
    for (const v of rawVideos) {
      const fKey = `${v.fileName}__${v.fileSize}`;
      if (seenFileKeys.has(fKey)) continue;
      seenFileKeys.add(fKey);
      if (!videosByChat.has(v.chatId)) videosByChat.set(v.chatId, []);
      videosByChat.get(v.chatId)!.push(v);
    }

    const items: MediaItem[] = [];
    for (const [chatId, vids] of videosByChat.entries()) {
      items.push(
        ...this.mapGroupedToMediaItems(
          chatId,
          vids,
          thumbnailUrlBuilder,
          streamUrlBuilder,
          mergedUrlBuilder,
          zipUrlBuilder
        )
      );
    }

    this.logger.log('Search', `searchMedia("${q}") -> ${rawVideos.length} raw -> ${items.length} grouped items`);
    return items;
  }

  async getFile(fileId: number): Promise<TdFileInfo> {
    if (!this.client) throw new Error('TDLib is not initialized');
    return await this.client.invoke({ _: 'getFile', file_id: fileId });
  }

  async refreshMessageFile(chatId: number, messageId: number): Promise<{ fileId: number; fileSize: number; fileName: string } | null> {
    if (!this.client || !chatId || !messageId) return null;
    try {
      const msg = await this.client.invoke({ _: 'getMessage', chat_id: chatId, message_id: messageId });
      const content = msg?.content;
      if (content?._ === 'messageVideo' && content.video?.video?.id) {
        return {
          fileId: content.video.video.id,
          fileSize: content.video.video.size || content.video.video.expected_size || 0,
          fileName: content.video.file_name || ''
        };
      }
      if (content?._ === 'messageDocument' && content.document?.document?.id) {
        return {
          fileId: content.document.document.id,
          fileSize: content.document.document.size || content.document.document.expected_size || 0,
          fileName: content.document.file_name || ''
        };
      }
      if (content?._ === 'messageAudio' && content.audio?.audio?.id) {
        const a = content.audio;
        return {
          fileId: a.audio.id,
          fileSize: a.audio.size || a.audio.expected_size || 0,
          fileName: a.file_name || a.title || ''
        };
      }
    } catch (err) {
      this.logger.log('TDLib:Refresh', `getMessage(${chatId}, ${messageId}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
  }

  async getFreshThumbnailFileId(chatId: number, messageId: number): Promise<number | null> {
    if (!this.client || !chatId || !messageId) return null;
    try {
      const msg = await this.client.invoke({ _: 'getMessage', chat_id: chatId, message_id: messageId });
      const content = msg?.content;
      if (content?._ === 'messageVideo') return content.video?.thumbnail?.file?.id || null;
      if (content?._ === 'messageDocument') return content.document?.thumbnail?.file?.id || null;
      if (content?._ === 'messageAudio') return content.audio?.album_cover_thumbnail?.file?.id || null;
    } catch {
      // Ignore deleted/inaccessible messages
    }
    return null;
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

  async deleteFile(fileId: number): Promise<void> {
    if (!this.client || !fileId) return;
    try {
      await this.client.invoke({ _: 'cancelDownloadFile', file_id: fileId, only_if_pending: false });
    } catch {
      // Ignore cancel errors
    }
    try {
      await this.client.invoke({ _: 'deleteFile', file_id: fileId });
      this.logger.log('TDLib:Cache', `Deleted cached fileId=${fileId}`);
    } catch (err) {
      this.logger.log('TDLib:Cache', `deleteFile(${fileId}) skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private getDirSize(dirPath: string): number {
    if (!fs.existsSync(dirPath)) return 0;
    let total = 0;
    try {
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, entry.name);
        try {
          if (entry.isDirectory()) total += this.getDirSize(full);
          else if (entry.isFile()) total += fs.statSync(full).size;
        } catch {
          // Skip locked/missing files
        }
      }
    } catch {
      // Skip unreadable directories
    }
    return total;
  }

  private deleteDirContents(dirPath: string, preserveNames = new Set<string>()): number {
    if (!fs.existsSync(dirPath)) return 0;
    let failedCount = 0;
    try {
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        if (preserveNames.has(entry.name)) continue;
        const full = path.join(dirPath, entry.name);
        try {
          fs.rmSync(full, { recursive: true, force: true });
        } catch (err) {
          failedCount++;
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.log('TDLib:Cache', `Could not delete "${entry.name}" (locked/in use): ${msg}`, true);
        }
      }
    } catch (err) {
      failedCount++;
      this.logger.log('TDLib:Cache', `Could not read cache dir: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    return failedCount;
  }

  cleanupStaleFilesOnStartup(): { freedBytes: number } {
    const filesDir = path.join(app.getPath('userData'), 'tdlib', 'files');
    const before = this.getDirSize(filesDir);
    if (before <= 0) return { freedBytes: 0 };

    const preserve = new Set<string>(['thumbnails', 'profile_photos', 'stickers', 'photos']);
    const failed = this.deleteDirContents(filesDir, preserve);
    const after = this.getDirSize(filesDir);
    const freed = Math.max(0, before - after);
    this.logger.log(
      'TDLib:Cache',
      `Startup cleanup freed ${(freed / 1048576).toFixed(1)} MB (remaining=${(after / 1048576).toFixed(1)} MB, failed=${failed})`
    );
    return { freedBytes: freed };
  }

  getCacheSizeBytes(): number {
    const filesDir = path.join(app.getPath('userData'), 'tdlib', 'files');
    return this.getDirSize(filesDir);
  }

  getUserDataTotalBytes(): number {
    return this.getDirSize(app.getPath('userData'));
  }

  getOtherUserDataBytes(): number {
    const userData = app.getPath('userData');
    if (!fs.existsSync(userData)) return 0;
    let total = 0;
    try {
      for (const entry of fs.readdirSync(userData, { withFileTypes: true })) {
        if (entry.name === 'tdlib' || entry.name === 'Cache' || entry.name === 'Code Cache') continue;
        const full = path.join(userData, entry.name);
        try {
          if (entry.isDirectory()) total += this.getDirSize(full);
          else if (entry.isFile()) total += fs.statSync(full).size;
        } catch {
          // Skip locked/missing files
        }
      }
    } catch {
      // Skip unreadable directories
    }
    return total;
  }

  async getStorageBreakdown(): Promise<{ tdlibFilesBytes: number; tdlibDbBytes: number }> {
    const tdRoot = path.join(app.getPath('userData'), 'tdlib');
    // Use TDLib's getStorageStatisticsFast to report TRUE downloaded bytes
    // (on Windows NTFS, fs.statSync().size reports the FULL sparse file size — e.g. 4 GB even when only 32 MB is downloaded!)
    if (this.client && this.status.state === 'ready') {
      try {
        const stats = await this.client.invoke({ _: 'getStorageStatisticsFast' });
        if (typeof stats?.files_size === 'number') {
          return {
            tdlibFilesBytes: stats.files_size,
            tdlibDbBytes: typeof stats.database_size === 'number' ? stats.database_size : this.getDirSize(path.join(tdRoot, 'db'))
          };
        }
      } catch (err) {
        this.logger.log('TDLib:Cache', `getStorageStatisticsFast failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return {
      tdlibFilesBytes: this.getDirSize(path.join(tdRoot, 'files')),
      tdlibDbBytes: this.getDirSize(path.join(tdRoot, 'db'))
    };
  }

  async clearCache(clearPosters = true): Promise<{ freedBytes: number }> {
    const filesDir = path.join(app.getPath('userData'), 'tdlib', 'files');
    const beforeStats = await this.getStorageBreakdown();
    const before = beforeStats.tdlibFilesBytes;

    if (this.client && this.status.state === 'ready') {
      try {
        await this.client.invoke({
          _: 'optimizeStorage',
          size: 0,
          ttl: 0,
          count: 0,
          immunity_delay: 0,
          file_types: clearPosters
            ? []
            : [
                { _: 'fileTypeVideo' },
                { _: 'fileTypeDocument' },
                { _: 'fileTypeAudio' },
                { _: 'fileTypeUnknown' }
              ],
          chat_ids: [],
          exclude_chat_ids: [],
          return_deleted_file_statistics: true,
          chat_limit: 0
        });
      } catch (err) {
        this.logger.log('TDLib:Cache', `optimizeStorage failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Safely purge physical files inside tdlib/files while ALWAYS preserving tdlib/db
    const preserve = clearPosters ? new Set<string>() : new Set<string>(['thumbnails', 'profile_photos', 'stickers', 'photos']);
    const failed = this.deleteDirContents(filesDir, preserve);

    const afterStats = await this.getStorageBreakdown();
    const after = afterStats.tdlibFilesBytes;
    const freed = Math.max(0, before - after);
    this.logger.log(
      'TDLib:Cache',
      `Cleared ${(freed / 1048576).toFixed(1)} MB (clearPosters=${clearPosters}, remaining=${(after / 1048576).toFixed(1)} MB, failed=${failed})`
    );
    return { freedBytes: freed };
  }
}
