import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppSettings, AuthStatus, DownloadItem, EpisodeItem, LogEntry, MediaItem, SeriesMeta, StreamMatch } from './types';
import teleflixLogo from './assets/teleflix_logo.png';

type Tab = 'home' | 'movies' | 'series' | 'channels' | 'mylist' | 'history';

function cleanTitle(name: string): string {
  return name.replace(/^(📦|🗄️|📺)\s*/u, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
}

function fmtBytes(bytes = 0): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function fmtTime(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

const GENRES = [
  'All',
  'Action',
  'Adventure',
  'Animation',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Fantasy',
  'Horror',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Thriller'
];

const CardThumb = React.memo(function CardThumb({
  src,
  alt,
  className,
  isAudio,
  isTelegramMedia
}: {
  src: string;
  alt: string;
  className: string;
  isAudio: boolean;
  isTelegramMedia: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (src && !failed) {
    return (
      <img
        className={className}
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <div
      className={className}
      style={{
        display: 'grid',
        placeItems: 'center',
        background: 'linear-gradient(135deg, #1b1f2a 0%, #10131a 100%)',
        color: '#6b7280'
      }}
    >
      {isAudio ? (
        <svg width="38" height="38" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
        </svg>
      ) : isTelegramMedia ? (
        <svg width="46" height="46" viewBox="0 0 24 24" fill="#9ca3af" opacity="0.72" aria-hidden="true">
          <path d="M8 5v14l11-7z" />
        </svg>
      ) : (
        <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 15-5-5L5 20" />
        </svg>
      )}
    </div>
  );
});

export default function App() {
  const [tab, setTab] = useState<Tab>('home');
  const [selectedGenre, setSelectedGenre] = useState<string>('All');
  const [auth, setAuth] = useState<AuthStatus>({ state: 'unconfigured' });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [rows, setRows] = useState<Array<{ title: string; catalogId: string; items: MediaItem[] }>>([]);
  const [seeAllCatalog, setSeeAllCatalog] = useState<{ title: string; catalogId: string; items: MediaItem[]; skip: number } | null>(null);

  const [channels, setChannels] = useState<MediaItem[]>([]);
  const [activeChannel, setActiveChannel] = useState<MediaItem | null>(null);
  const [topics, setTopics] = useState<MediaItem[]>([]);
  const [activeTopic, setActiveTopic] = useState<MediaItem | null>(null);
  const [channelItems, setChannelItems] = useState<MediaItem[]>([]);
  const [channelSearch, setChannelSearch] = useState('');
  const [lastMsgId, setLastMsgId] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);

  const [myList, setMyList] = useState<MediaItem[]>([]);
  const [history, setHistory] = useState<MediaItem[]>([]);
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MediaItem[] | null>(null);
  const [searchTelegramVideos, setSearchTelegramVideos] = useState<MediaItem[]>([]);
  const [searchTelegramChannels, setSearchTelegramChannels] = useState<MediaItem[]>([]);
  const [searchFilter, setSearchFilter] = useState<'all' | 'movies' | 'series' | 'videos' | 'channels'>('all');
  const [openedFromSearch, setOpenedFromSearch] = useState(false);

  // Multi-select batch download state
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMap, setSelectedMap] = useState<Record<string, MediaItem>>({});

  // Modals
  const [contextItem, setContextItem] = useState<MediaItem | null>(null);
  const [linkModal, setLinkModal] = useState<{ title: string; url: string } | null>(null);
  const [infoModal, setInfoModal] = useState<MediaItem | null>(null);
  const [resumePrompt, setResumePrompt] = useState<{ item: MediaItem; positionMs: number } | null>(null);
  const [splitModal, setSplitModal] = useState<{ item: MediaItem; reverseOrder: boolean } | null>(null);
  const [partsPickerItem, setPartsPickerItem] = useState<MediaItem | null>(null);
  const [compressedZipWarning, setCompressedZipWarning] = useState<{ item: MediaItem; method: number } | null>(null);
  const [detailsMeta, setDetailsMeta] = useState<SeriesMeta | null>(null);
  const [activeSeason, setActiveSeason] = useState<number>(1);
  const [streamMatches, setStreamMatches] = useState<StreamMatch[] | null>(null);
  const [matchingLabel, setMatchingLabel] = useState('');
  const [matchingEpisodeKey, setMatchingEpisodeKey] = useState<string | null>(null);
  const [matchingLoading, setMatchingLoading] = useState(false);

  const [showDownloads, setShowDownloads] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showChannelPicker, setShowChannelPicker] = useState(false);
  const [showChannelOptions, setShowChannelOptions] = useState(false);
  const [showChannelSearch, setShowChannelSearch] = useState(false);
  const [pinnedItems, setPinnedItems] = useState<MediaItem[] | null>(null);
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerFilter, setPickerFilter] = useState<'All' | 'Channel' | 'Forum' | 'Group' | 'Bot' | 'Chat' | 'Archived'>('All');
  const [showLogs, setShowLogs] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [cacheSizeBytes, setCacheSizeBytes] = useState<number>(0);
  const [tdlibDbBytes, setTdlibDbBytes] = useState<number>(0);
  const [otherDataBytes, setOtherDataBytes] = useState<number>(0);
  const [toast, setToast] = useState<string | null>(null);
  const lastLaunchRef = useRef<number>(0);

  // Login inputs
  const [apiIdInput, setApiIdInput] = useState('');
  const [apiHashInput, setApiHashInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  useEffect(() => {
    void (async () => {
      const [s, a, ml, h, dl, dRows] = await Promise.all([
        window.teleflix.getSettings(),
        window.teleflix.getAuthStatus(),
        window.teleflix.getMyList(),
        window.teleflix.getWatchHistory(),
        window.teleflix.getDownloads(),
        window.teleflix.getDiscoveryRows('home')
      ]);
      setSettings(s);
      setApiIdInput(s.apiId ? String(s.apiId) : '');
      setApiHashInput(s.apiHash || '');
      setAuth(a);
      setMyList(ml);
      setHistory(h);
      setDownloads(dl);
      setRows(dRows);
      if (s.defaultOpenChannels) {
        setTab('channels');
        if (a.state === 'ready') {
          void window.teleflix.listChannels().then(setChannels);
        }
      }
    })();

    const offAuth = window.teleflix.onAuthStatus((status) => {
      setAuth(status);
      if (status.state === 'ready') {
        void window.teleflix.listChannels().then(setChannels);
      }
    });
    const offDl = window.teleflix.onDownloadsUpdated(setDownloads);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectionMode(false);
        setSelectedMap({});
        setContextItem(null);
        setLinkModal(null);
        setInfoModal(null);
        setSplitModal(null);
        setPartsPickerItem(null);
        setCompressedZipWarning(null);
        setResumePrompt(null);
        setDetailsMeta(null);
        setShowDownloads(false);
        setShowSettings(false);
        setShowChannelPicker(false);
        setShowChannelOptions(false);
        setShowChannelSearch(false);
        setPinnedItems(null);
        setShowLogs(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      offAuth();
      offDl();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    if (!showSettings) return;
    void window.teleflix.getStorageBreakdown().then((b) => {
      setCacheSizeBytes(b.cacheBytes);
      setTdlibDbBytes(b.tdlibDbBytes);
      setOtherDataBytes(b.otherBytes);
    });
  }, [showSettings]);

  useEffect(() => {
    if (!showLogs) return;
    void window.teleflix.getLogs().then(setLogs);
    const id = setInterval(() => {
      void window.teleflix.getLogs().then(setLogs);
    }, 1500);
    return () => clearInterval(id);
  }, [showLogs]);

  const myListIds = useMemo(() => new Set(myList.map((i) => i.id)), [myList]);
  const selectedList = useMemo(() => Object.values(selectedMap), [selectedMap]);
  const activeDlCount = useMemo(
    () => downloads.filter((d) => d.status === 'downloading' || d.status === 'queued' || d.status === 'combining').length,
    [downloads]
  );

  const loadDiscoveryMode = async (mode: 'home' | 'movies' | 'series') => {
    setTab(mode);
    setSelectedGenre('All');
    setSearchResults(null);
    setOpenedFromSearch(false);
    setSeeAllCatalog(null);
    setSelectionMode(false);
    setSelectedMap({});
    setLoading(true);
    try {
      setRows(await window.teleflix.getDiscoveryRows(mode));
    } finally {
      setLoading(false);
    }
  };

  const selectGenre = async (genre: string) => {
    setSelectedGenre(genre);
    setSearchResults(null);
    if (genre === 'All') {
      setSeeAllCatalog(null);
      return;
    }
    const base = tab === 'series' ? 'series' : 'movie';
    const catalogId = `${base}/top/genre=${encodeURIComponent(genre)}`;
    setLoading(true);
    try {
      const items = await window.teleflix.getCatalog(catalogId, 0);
      setSeeAllCatalog({
        title: `${genre} ${tab === 'series' ? 'TV Series' : 'Movies'}`,
        catalogId,
        items,
        skip: 0
      });
    } finally {
      setLoading(false);
    }
  };

  const openChannelsTab = async () => {
    setTab('channels');
    setSearchResults(null);
    setOpenedFromSearch(false);
    setSeeAllCatalog(null);
    setSelectionMode(false);
    setSelectedMap({});
    if (auth.state === 'ready') {
      setLoading(true);
      try {
        setChannels(await window.teleflix.listChannels());
      } finally {
        setLoading(false);
      }
    }
  };

  const openChannel = async (ch: MediaItem) => {
    if (!ch.chatId) return;
    setActiveChannel(ch);
    setActiveTopic(null);
    setChannelSearch('');
    setSelectionMode(false);
    setSelectedMap({});
    setLoading(true);
    try {
      if (ch.isForum) {
        const t = await window.teleflix.getForumTopics(ch.chatId);
        setTopics(t);
        if (t.length > 0) {
          setChannelItems([]);
          setHasMore(false);
          return;
        }
      } else {
        setTopics([]);
      }
      const res = await window.teleflix.fetchChannelMedia(ch.chatId, 0, 60, 0, '');
      setChannelItems(res.items);
      setLastMsgId(res.lastMessageId);
      setHasMore(res.hasMore);
    } finally {
      setLoading(false);
    }
  };

  const openTopic = async (topic: MediaItem) => {
    if (!activeChannel?.chatId || !topic.topicId) return;
    setActiveTopic(topic);
    setLoading(true);
    try {
      const res = await window.teleflix.fetchChannelMedia(activeChannel.chatId, 0, 60, topic.topicId, '');
      setChannelItems(res.items);
      setLastMsgId(res.lastMessageId);
      setHasMore(res.hasMore);
    } finally {
      setLoading(false);
    }
  };

  const runChannelSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChannel?.chatId) return;
    setLoading(true);
    try {
      const res = await window.teleflix.fetchChannelMedia(
        activeChannel.chatId,
        0,
        60,
        activeTopic?.topicId || 0,
        channelSearch
      );
      setChannelItems(res.items);
      setLastMsgId(res.lastMessageId);
      setHasMore(res.hasMore);
    } finally {
      setLoading(false);
    }
  };

  const loadMoreChannel = async () => {
    if (!activeChannel?.chatId || !hasMore || loading) return;
    setLoading(true);
    try {
      const res = await window.teleflix.fetchChannelMedia(
        activeChannel.chatId,
        lastMsgId,
        80,
        activeTopic?.topicId || 0,
        channelSearch
      );
      setChannelItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const unique = res.items.filter((x) => !seen.has(x.id));
        return [...prev, ...unique];
      });
      setLastMsgId(res.lastMessageId);
      setHasMore(res.hasMore);
    } finally {
      setLoading(false);
    }
  };

  const handleContentScroll = (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 400) {
      if (tab === 'channels' && activeChannel && (topics.length === 0 || activeTopic) && hasMore && !loading) {
        void loadMoreChannel();
      } else if (seeAllCatalog && !loading) {
        const nextSkip = seeAllCatalog.skip + 25;
        setLoading(true);
        void window.teleflix
          .getCatalog(seeAllCatalog.catalogId, nextSkip)
          .then((more) => {
            if (more.length > 0) {
              setSeeAllCatalog((prev) => {
                if (!prev) return null;
                const seen = new Set(prev.items.map((x) => x.id));
                return { ...prev, items: [...prev.items, ...more.filter((x) => !seen.has(x.id))], skip: nextSkip };
              });
            }
          })
          .finally(() => setLoading(false));
      }
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      setOpenedFromSearch(false);
      setSearchTelegramVideos([]);
      setSearchTelegramChannels([]);
      return;
    }
    setLoading(true);
    setSearchFilter('all');
    try {
      const [cinemetaRes, tgItems] = await Promise.all([
        window.teleflix.searchCinemeta(q),
        auth.state === 'ready'
          ? window.teleflix.searchMedia(q, true)
          : Promise.resolve([])
      ]);
      const qLower = q.toLowerCase();
      const chMatches =
        auth.state === 'ready'
          ? channels.filter((c) => c.title.toLowerCase().includes(qLower) || c.id.includes(qLower))
          : [];
      setSearchResults(cinemetaRes);
      setOpenedFromSearch(false);
      setSearchTelegramVideos(tgItems);
      setSearchTelegramChannels(chMatches);
      setSeeAllCatalog(null);
      setTab('home');
    } finally {
      setLoading(false);
    }
  };

  const openDetails = async (item: MediaItem) => {
    const type = item.type === 'series' ? 'series' : 'movie';
    setStreamMatches(null);
    setMatchingLabel('');
    setMatchingEpisodeKey(null);
    try {
      const meta = await window.teleflix.getSeriesMeta(item.id, type);
      setDetailsMeta(meta);
      const seasonNums = Object.keys(meta.seasons).map(Number).sort((a, b) => a - b);
      setActiveSeason(seasonNums[0] || 1);
      if (meta.type === 'movie' && auth.state === 'ready') {
        void findStreamsFor(meta.title, meta.year);
      }
    } catch {
      setInfoModal(item);
    }
  };

  const findStreamsFor = async (title: string, year?: string, season?: number, episode?: number) => {
    if (auth.state !== 'ready') {
      showToast('Connect Telegram (TDLib) in Settings first');
      return;
    }
    setMatchingLoading(true);
    setMatchingEpisodeKey(season && episode ? `${season}_${episode}` : null);
    setMatchingLabel(season && episode ? `${title} S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : title);
    try {
      const matches = await window.teleflix.searchStreams(title, year, season, episode);
      setStreamMatches(matches);
    } finally {
      setMatchingLoading(false);
    }
  };

  const launchPlayWithResumeCheck = async (item: MediaItem) => {
    const saved = await window.teleflix.getResumePoint(item.id);
    if (saved && saved.positionMs > 3000 && !settings?.alwaysResume) {
      setResumePrompt({ item, positionMs: saved.positionMs });
      return;
    }
    const startMs = saved && saved.positionMs > 3000 ? saved.positionMs : 0;
    await doLaunchPlay(item, startMs);
  };

  const doLaunchPlay = async (item: MediaItem, startMs: number) => {
    const now = Date.now();
    if (now - lastLaunchRef.current < 1200) return;
    lastLaunchRef.current = now;
    try {
      const res = await window.teleflix.playItem(item, startMs);
      setHistory(await window.teleflix.getWatchHistory());
      showToast(`Opened in ${res.launched}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to launch player');
    }
  };

  const requestDownload = (item: MediaItem) => {
    if (item.parts && item.parts.length > 1) {
      setSplitModal({ item, reverseOrder: false });
      return;
    }
    void window.teleflix.enqueueDownload(item);
    showToast('Queued for download');
  };

  const toggleSelect = (item: MediaItem) => {
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[item.id]) delete next[item.id];
      else next[item.id] = item;
      return next;
    });
  };

  const handleCardClick = async (item: MediaItem) => {
    if (selectionMode && item.type !== 'channel' && item.type !== 'topic') {
      toggleSelect(item);
      return;
    }
    if (item.type === 'channel') {
      void openChannel(item);
      return;
    }
    if (item.type === 'topic') {
      void openTopic(item);
      return;
    }
    if (item.type === 'telegram_media' || item.type === 'history_group') {
      const zipNameRe = /\.zip(\.\d{3,4})?$|\.z\d{2,3}$|\.rar$|\.r\d{2,3}$|\.7z(\.\d{3,4})?$/i;
      const isZipMime = (m?: string) =>
        m === 'application/zip' || m === 'application/x-zip-compressed' || m === 'application/x-7z-compressed' || m === 'application/x-rar-compressed';
      const isZip =
        item.id.startsWith('zip_') ||
        isZipMime(item.mimeType) ||
        zipNameRe.test((item.title || '').trim()) ||
        zipNameRe.test((item.originalFileName || '').trim()) ||
        Boolean(item.parts && item.parts.some((p) => isZipMime(p.mimeType) || zipNameRe.test((p.fileName || '').trim())));
      const splitPartNameRe = /(?:[._\s-]*(?:part|pt|cd)[._\s-]*\d{1,4}(?=\.[^.]+$|$)|\((?:part|pt)?\s*\d{1,4}\)|\.\d{3,4}$)/i;
      const isSplitCandidate =
        item.type === 'history_group' ||
        item.id.startsWith('group_') ||
        Boolean(item.streamUrl && item.streamUrl.includes('/merged/')) ||
        splitPartNameRe.test((item.originalFileName || '').trim()) ||
        splitPartNameRe.test((item.title || '').trim());

      if (!isZip && item.parts && item.parts.length > 1) {
        setPartsPickerItem(item);
        return;
      }
      if (!isZip && isSplitCandidate && (!item.parts || item.parts.length <= 1)) {
        let chatId = item.chatId || item.parts?.[0]?.chatId || 0;
        let messageId = item.messageId || item.parts?.[0]?.messageId || 0;
        if ((!chatId || !messageId) && item.id) {
          const clean = item.id.replace(/^(single_|stream_|automovie_|zip_|group_)/, '');
          const segs = clean.split('_');
          if (segs.length >= 2) {
            const c = Number(segs[0]);
            const m = Number(segs[1]);
            if (Number.isFinite(c) && c !== 0) chatId = c;
            if (Number.isFinite(m) && m !== 0) messageId = m;
          }
        }
        if (chatId) {
          setLoading(true);
          try {
            const res = messageId
              ? await window.teleflix.fetchMediaAroundMessage(chatId, messageId, 0)
              : await window.teleflix.fetchChannelMedia(chatId, 0, 200, 0, '');
            const match = res.items.find(
              (x) =>
                x.parts &&
                x.parts.length > 1 &&
                (x.id === item.id ||
                  (messageId > 0 && x.parts.some((p) => p.messageId === messageId)) ||
                  x.title.toLowerCase() === item.title.toLowerCase())
            );
            if (match && match.parts && match.parts.length > 1) {
              setPartsPickerItem(match);
              return;
            }
          } catch {
            // Fall through to direct play
          } finally {
            setLoading(false);
          }
        }
      }
      if (isZip) {
        const probeId = item.parts?.[0]?.fileId || item.fileId || 0;
        if (probeId > 0) {
          const method = await window.teleflix.probeZipCompression(probeId, item.parts?.[0]?.fileSize || item.fileSize || 0);
          if (method > 0) {
            setCompressedZipWarning({ item, method });
            return;
          }
        }
      }
      await launchPlayWithResumeCheck(item);
      return;
    }
    await openDetails(item);
  };

  const handleToggleBookmark = async (e: React.MouseEvent, item: MediaItem) => {
    e.stopPropagation();
    const res = await window.teleflix.toggleMyList(item);
    setMyList(res.items);
    showToast(res.bookmarked ? 'Added to My List' : 'Removed from My List');
  };

  const handleBatchDownload = async () => {
    const added = await window.teleflix.enqueueBatchDownload(selectedList);
    setSelectionMode(false);
    setSelectedMap({});
    showToast(`Queued ${added.length} download${added.length === 1 ? '' : 's'}`);
  };

  const toggleMonitoredChannel = async (chatIdStr: string) => {
    if (!settings) return;
    const set = new Set(settings.monitoredChannels);
    if (set.has(chatIdStr)) set.delete(chatIdStr);
    else set.add(chatIdStr);
    setSettings(await window.teleflix.updateSettings({ monitoredChannels: [...set] }));
  };

  const monitoredChannelList = useMemo(() => {
    const ids = new Set(settings?.monitoredChannels || []);
    return channels.filter((ch) => ids.has(ch.id));
  }, [channels, settings?.monitoredChannels]);

  const filteredPickerChannels = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    return channels.filter((ch) => {
      if (pickerFilter !== 'All' && !ch.rating.includes(pickerFilter)) return false;
      if (!q) return true;
      return ch.title.toLowerCase().includes(q) || ch.id.includes(q);
    });
  }, [channels, pickerSearch, pickerFilter]);

  const visibleSelectable = useMemo(() => {
    if (tab === 'channels' && activeChannel) return channelItems;
    if (tab === 'mylist') return myList;
    if (tab === 'history') return history;
    return [];
  }, [tab, activeChannel, channelItems, myList, history]);

  const heroItem = useMemo(() => {
    if ((tab === 'home' || tab === 'movies' || tab === 'series') && searchResults === null && !seeAllCatalog) {
      return rows[0]?.items[0] || null;
    }
    return null;
  }, [tab, searchResults, seeAllCatalog, rows]);

  const renderCard = (item: MediaItem, isVideo = false) => {
    const isSelected = Boolean(selectedMap[item.id]);
    const isBookmarked = myListIds.has(item.id);

    return (
      <div
        key={item.id}
        data-media-id={item.id}
        className={`media-card ${selectionMode && isSelected ? 'selected' : ''}`}
        onClick={() => void handleCardClick(item)}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextItem(item);
        }}
      >
        <div className="card-badge-tl">
          {selectionMode ? (
            <div className={`check-circle ${isSelected ? 'checked' : ''}`}>{isSelected ? '✓' : ''}</div>
          ) : (
            (item.type === 'telegram_media' || item.type === 'history_group') && (
              <button
                className="mini-btn"
                title="Download"
                onClick={(e) => {
                  e.stopPropagation();
                  requestDownload(item);
                }}
              >
                ↓
              </button>
            )
          )}
        </div>

        <div className="card-badge-tr">
          {!selectionMode && (
            <>
              <button className="mini-btn" title="My List" onClick={(e) => void handleToggleBookmark(e, item)}>
                {isBookmarked ? '★' : '☆'}
              </button>
              <button
                className="mini-btn"
                title="More actions"
                onClick={(e) => {
                  e.stopPropagation();
                  setContextItem(item);
                }}
              >
                ⋯
              </button>
            </>
          )}
        </div>

        <CardThumb
          src={item.posterUrl}
          alt={item.title}
          className={isVideo ? 'thumb-video' : 'thumb-poster'}
          isAudio={
            (item.mimeType || '').startsWith('audio/') ||
            /\.(mp3|flac|aac|ogg|opus|wav|wma|m4a|alac|aiff|ape|wv)$/i.test(item.originalFileName || item.title || '')
          }
          isTelegramMedia={item.type === 'telegram_media' || item.type === 'history_group'}
        />

        {(item.type === 'telegram_media' || item.type === 'history_group') && (() => {
          const fname = (item.originalFileName || item.title || '').toLowerCase();
          const isZip =
            item.mimeType === 'application/zip' ||
            item.mimeType === 'application/x-zip-compressed' ||
            /\.zip(\.\d{3})?$|\.z\d{2,3}$|\.rar$|\.7z(\.\d{3})?$/i.test(fname) ||
            Boolean(item.rating && item.rating.toLowerCase().includes('archive'));
          const partCount = item.parts?.length || 0;
          const isSplit = partCount > 1 || Boolean(item.rating && item.rating.toLowerCase().includes('split'));
          if (!isZip && !isSplit) return null;

          const label = isZip && isSplit
            ? `🗄️ Split ZIP${partCount > 1 ? ` (${partCount} parts)` : ''}`
            : isZip
            ? '🗄️ ZIP Archive'
            : `📦 Split Video${partCount > 1 ? ` (${partCount} parts)` : ''}`;
          const bg = isZip ? 'rgba(245, 158, 11, 0.92)' : 'rgba(59, 130, 246, 0.92)';

          return (
            <div
              style={{
                position: 'absolute',
                left: 8,
                bottom: 58,
                padding: '2px 7px',
                borderRadius: 6,
                background: bg,
                color: '#fff',
                fontSize: 10,
                fontWeight: 800,
                letterSpacing: 0.2,
                boxShadow: '0 2px 6px rgba(0,0,0,0.45)',
                pointerEvents: 'none'
              }}
            >
              {label}
            </div>
          );
        })()}

        <div className="card-body">
          <div className="card-title">{cleanTitle(item.title)}</div>
          <div className="card-meta">
            {[item.year, item.rating].filter(Boolean).join('  •  ') || (item.fileSize ? fmtBytes(item.fileSize) : item.type)}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="app-shell">
      <header className="header">
        <div
          className="brand"
          onClick={() => void loadDiscoveryMode('home')}
          style={{ display: 'flex', alignItems: 'center', gap: 8 }}
        >
          <img src={teleflixLogo} alt="Teleflix" style={{ width: 28, height: 28, borderRadius: 7, objectFit: 'cover' }} />
          <span>TELEFLIX</span>
        </div>

        <div className="nav-pills">
          <button className={`pill-btn ${tab === 'home' ? 'active' : ''}`} onClick={() => void loadDiscoveryMode('home')}>Home</button>
          <button className={`pill-btn ${tab === 'movies' ? 'active' : ''}`} onClick={() => void loadDiscoveryMode('movies')}>Movies</button>
          <button className={`pill-btn ${tab === 'series' ? 'active' : ''}`} onClick={() => void loadDiscoveryMode('series')}>TV Series</button>
          <button className={`pill-btn ${tab === 'channels' ? 'active' : ''}`} onClick={() => void openChannelsTab()}>Channels</button>
          <button
            className={`pill-btn ${tab === 'mylist' ? 'active' : ''}`}
            onClick={() => {
              setTab('mylist');
              setSearchResults(null);
              setOpenedFromSearch(false);
              setSeeAllCatalog(null);
              setSelectionMode(false);
              setSelectedMap({});
            }}
          >
            My List ({myList.length})
          </button>
          <button
            className={`pill-btn ${tab === 'history' ? 'active' : ''}`}
            onClick={() => {
              setTab('history');
              setSearchResults(null);
              setOpenedFromSearch(false);
              setSeeAllCatalog(null);
              setSelectionMode(false);
              setSelectedMap({});
              void window.teleflix.getWatchHistory().then(setHistory);
            }}
          >
            History ({history.length})
          </button>
        </div>

        <form className="search-wrap" onSubmit={(e) => void handleSearch(e)}>
          <input
            className="search-input"
            placeholder="Search movies, series, Telegram videos..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <button className="icon-btn" type="submit">Search</button>
        </form>

        <button className="icon-btn" onClick={() => setShowDownloads(true)}>
          ↓ Downloads{activeDlCount > 0 ? ` (${activeDlCount})` : ''}
        </button>
        <button className="icon-btn" onClick={() => setShowSettings(true)}>⚙</button>
      </header>

      <main className="content" onScroll={handleContentScroll}>
        {/* Unified Search results (matches Android SearchActivity: Movies + TV Shows + Telegram Videos + Channels with See All) */}
        {searchResults !== null && !openedFromSearch && (() => {
          const movieResults = searchResults.filter((i) => i.type === 'movie');
          const seriesResults = searchResults.filter((i) => i.type === 'series');
          const totalSearchCount = searchResults.length + searchTelegramVideos.length + searchTelegramChannels.length;
          const visibleChannels = searchFilter === 'all' ? searchTelegramChannels.slice(0, 6) : searchTelegramChannels;
          const visibleMovies = searchFilter === 'all' ? movieResults.slice(0, 10) : movieResults;
          const visibleSeries = searchFilter === 'all' ? seriesResults.slice(0, 10) : seriesResults;
          const visibleVideos = searchFilter === 'all' ? searchTelegramVideos.slice(0, 8) : searchTelegramVideos;

          return (
            <>
              <div className="subbar">
                <div className="subbar-title">
                  Search: "{searchQuery}" ({totalSearchCount})
                </div>
                <button
                  className="btn-secondary"
                  onClick={() => {
                    setSearchResults(null);
                    setSearchTelegramVideos([]);
                    setSearchTelegramChannels([]);
                    setSearchFilter('all');
                  }}
                >
                  Clear Search
                </button>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
                <button className={`pill-btn ${searchFilter === 'all' ? 'active' : ''}`} onClick={() => setSearchFilter('all')}>
                  ⚡ All ({totalSearchCount})
                </button>
                <button className={`pill-btn ${searchFilter === 'movies' ? 'active' : ''}`} onClick={() => setSearchFilter('movies')}>
                  🎬 Movies ({movieResults.length})
                </button>
                <button className={`pill-btn ${searchFilter === 'series' ? 'active' : ''}`} onClick={() => setSearchFilter('series')}>
                  📺 TV Shows ({seriesResults.length})
                </button>
                <button className={`pill-btn ${searchFilter === 'videos' ? 'active' : ''}`} onClick={() => setSearchFilter('videos')}>
                  🎥 Telegram Videos ({searchTelegramVideos.length})
                </button>
                <button className={`pill-btn ${searchFilter === 'channels' ? 'active' : ''}`} onClick={() => setSearchFilter('channels')}>
                  📁 Channels ({searchTelegramChannels.length})
                </button>
              </div>

              {(searchFilter === 'all' || searchFilter === 'channels') && searchTelegramChannels.length > 0 && (
                <section className="row-section">
                  <div className="row-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <div className="row-title">Telegram Channels ({searchTelegramChannels.length})</div>
                    {searchFilter === 'all' && searchTelegramChannels.length > visibleChannels.length && (
                      <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => setSearchFilter('channels')}>See All ›</button>
                    )}
                  </div>
                  <div className="channel-list">
                    {visibleChannels.map((ch) => (
                      <div key={ch.id} className="channel-card" onClick={() => { setOpenedFromSearch(true); setTab('channels'); void openChannel(ch); }}>
                        {ch.posterUrl ? (
                          <img src={ch.posterUrl} alt={ch.title} style={{ width: 40, height: 40, borderRadius: 10, objectFit: 'cover', flexShrink: 0 }} />
                        ) : (
                          <div style={{ width: 40, height: 40, borderRadius: 10, background: 'rgba(59,130,246,0.2)', color: '#93c5fd', display: 'grid', placeItems: 'center', fontWeight: 800, flexShrink: 0 }}>
                            {(ch.title || '?').charAt(0).toUpperCase()}
                          </div>
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ch.title}</div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{ch.rating}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {(searchFilter === 'all' || searchFilter === 'movies') && movieResults.length > 0 && (
                <section className="row-section">
                  <div className="row-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <div className="row-title">Movies ({movieResults.length})</div>
                    {searchFilter === 'all' && movieResults.length > visibleMovies.length && (
                      <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => setSearchFilter('movies')}>See All ›</button>
                    )}
                  </div>
                  <div className="poster-grid">{visibleMovies.map((i) => renderCard(i, false))}</div>
                </section>
              )}

              {(searchFilter === 'all' || searchFilter === 'series') && seriesResults.length > 0 && (
                <section className="row-section">
                  <div className="row-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <div className="row-title">TV Shows ({seriesResults.length})</div>
                    {searchFilter === 'all' && seriesResults.length > visibleSeries.length && (
                      <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => setSearchFilter('series')}>See All ›</button>
                    )}
                  </div>
                  <div className="poster-grid">{visibleSeries.map((i) => renderCard(i, false))}</div>
                </section>
              )}

              {(searchFilter === 'all' || searchFilter === 'videos') && searchTelegramVideos.length > 0 && (
                <section className="row-section">
                  <div className="row-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <div className="row-title">Telegram Videos ({searchTelegramVideos.length})</div>
                    {searchFilter === 'all' && searchTelegramVideos.length > visibleVideos.length && (
                      <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => setSearchFilter('videos')}>See All ›</button>
                    )}
                  </div>
                  <div className="video-grid">{visibleVideos.map((i) => renderCard(i, true))}</div>
                </section>
              )}

              {totalSearchCount === 0 && (
                <div className="empty-state">No results found for "{searchQuery}".</div>
              )}
              {searchFilter === 'movies' && movieResults.length === 0 && (
                <div className="empty-state">No movies found for "{searchQuery}".</div>
              )}
              {searchFilter === 'series' && seriesResults.length === 0 && (
                <div className="empty-state">No TV shows found for "{searchQuery}".</div>
              )}
              {searchFilter === 'videos' && searchTelegramVideos.length === 0 && (
                <div className="empty-state">No Telegram videos found for "{searchQuery}".</div>
              )}
              {searchFilter === 'channels' && searchTelegramChannels.length === 0 && (
                <div className="empty-state">No channels found for "{searchQuery}".</div>
              )}
            </>
          );
        })()}

        {/* Genre filter pills for Movies & TV Series */}
        {(tab === 'movies' || tab === 'series') && searchResults === null && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
            {GENRES.map((g) => (
              <button
                key={g}
                className={`pill-btn ${selectedGenre === g ? 'active' : ''}`}
                style={{ padding: '5px 11px', fontSize: 12 }}
                onClick={() => void selectGenre(g)}
              >
                {g}
              </button>
            ))}
          </div>
        )}

        {/* See All catalog view */}
        {searchResults === null && seeAllCatalog && (
          <>
            <div className="subbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button className="btn-secondary" onClick={() => { setSeeAllCatalog(null); setSelectedGenre('All'); }}>← Back</button>
                <div className="subbar-title">{seeAllCatalog.title}</div>
              </div>
            </div>
            <div className="poster-grid">{seeAllCatalog.items.map((i) => renderCard(i, false))}</div>
            {loading && <div style={{ textAlign: 'center', padding: 16, color: 'var(--text-secondary)', fontSize: 13 }}>Loading more...</div>}
          </>
        )}

        {/* Discovery rows with Hero Billboard */}
        {(tab === 'home' || tab === 'movies' || tab === 'series') && searchResults === null && !seeAllCatalog && (
          <>
            {heroItem && (
              <div
                className="hero"
                style={{ backgroundImage: `url(${heroItem.backgroundUrl || heroItem.posterUrl})` }}
              >
                <div className="hero-overlay" />
                <div className="hero-content">
                  <div className="hero-badge">🔥 FEATURED</div>
                  <div className="hero-title">{heroItem.title}</div>
                  <div className="hero-meta">
                    {[heroItem.year, heroItem.rating ? `⭐ ${heroItem.rating}` : ''].filter(Boolean).join('  •  ')}
                  </div>
                  <div className="hero-overview">{heroItem.overview}</div>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button className="btn-primary" onClick={() => void openDetails(heroItem)}>▶ View & Find Streams</button>
                    <button className="btn-secondary" onClick={(e) => void handleToggleBookmark(e, heroItem)}>
                      {myListIds.has(heroItem.id) ? '✓ In My List' : '+ My List'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {rows.map((row) => (
              <section className="row-section" key={row.catalogId}>
                <div className="row-header">
                  <div className="row-title">{row.title}</div>
                  <button
                    className="btn-secondary"
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={async () => {
                      const items = await window.teleflix.getCatalog(row.catalogId, 0);
                      setSeeAllCatalog({ title: row.title, catalogId: row.catalogId, items, skip: 0 });
                    }}
                  >
                    See All ›
                  </button>
                </div>
                <div className="h-scroll">{row.items.map((i) => renderCard(i, false))}</div>
              </section>
            ))}
          </>
        )}

        {/* Channels Tab */}
        {tab === 'channels' && auth.state !== 'ready' && (
          <div className="empty-state">
            <p style={{ marginBottom: 14 }}>Connect your Telegram account via TDLib in Settings to browse channels and stream videos.</p>
            <button className="btn-primary" onClick={() => setShowSettings(true)}>Connect Telegram (TDLib)</button>
          </div>
        )}

        {tab === 'channels' && auth.state === 'ready' && !activeChannel && (
          <>
            <div className="subbar">
              <div className="subbar-title">
                Monitored Channels ({monitoredChannelList.length})
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn-primary"
                  onClick={() => {
                    setPickerSearch('');
                    setShowChannelPicker(true);
                    if (channels.length === 0) void window.teleflix.listChannels().then(setChannels);
                  }}
                >
                  + Pick Channels
                </button>
                <button className="btn-secondary" onClick={() => void openChannelsTab()}>Refresh</button>
              </div>
            </div>
            {monitoredChannelList.length === 0 ? (
              <div className="empty-state">
                <p style={{ marginBottom: 14 }}>No channels selected yet. Choose which Telegram channels & forums you want to browse and monitor for Cinemeta stream matching.</p>
                <button
                  className="btn-primary"
                  onClick={() => {
                    setPickerSearch('');
                    setShowChannelPicker(true);
                  }}
                >
                  + Choose Channels
                </button>
              </div>
            ) : (
              <div className="channel-list">
                {monitoredChannelList.map((ch) => (
                  <div key={ch.id} className="channel-card" onClick={() => void openChannel(ch)}>
                    {ch.posterUrl ? (
                      <img
                        src={ch.posterUrl}
                        alt={ch.title}
                        loading="lazy"
                        style={{ width: 44, height: 44, borderRadius: 12, objectFit: 'cover', flexShrink: 0, background: '#14161c' }}
                      />
                    ) : (
                      <div
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 12,
                          flexShrink: 0,
                          background: 'rgba(59, 130, 246, 0.2)',
                          color: '#93c5fd',
                          display: 'grid',
                          placeItems: 'center',
                          fontWeight: 800,
                          fontSize: 17
                        }}
                      >
                        {(ch.title || '?').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ch.title}</div>
                    </div>
                    <button
                      className="btn-secondary"
                      style={{ padding: '4px 9px', fontSize: 11 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleMonitoredChannel(ch.id);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* Forum topics inside active channel */}
        {tab === 'channels' && auth.state === 'ready' && activeChannel && topics.length > 0 && !activeTopic && (
          <>
            <div className="subbar sticky-subbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  className="btn-secondary"
                  onClick={() => {
                    setActiveChannel(null);
                    setTopics([]);
                    if (openedFromSearch) setOpenedFromSearch(false);
                  }}
                >
                  ← {openedFromSearch ? 'Search' : 'Channels'}
                </button>
                <div className="subbar-title">{activeChannel.title} — Topics ({topics.length})</div>
              </div>
            </div>
            <div className="channel-list">
              {topics.map((t) => (
                <div key={t.id} className="channel-card" onClick={() => void openTopic(t)}>
                  <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</div>
                  <span style={{ color: 'var(--accent-blue)' }}>→</span>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Channel / Topic Video Grid */}
        {tab === 'channels' && auth.state === 'ready' && activeChannel && (topics.length === 0 || activeTopic) && (
          <>
            <div className="subbar sticky-subbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  className="btn-secondary"
                  onClick={() => {
                    if (activeTopic) {
                      setActiveTopic(null);
                      setChannelItems([]);
                    } else {
                      setActiveChannel(null);
                      if (openedFromSearch) setOpenedFromSearch(false);
                    }
                    setSelectionMode(false);
                    setSelectedMap({});
                  }}
                >
                  ← {activeTopic ? 'Topics' : (openedFromSearch ? 'Search' : 'Channels')}
                </button>
                <div className="subbar-title">{activeTopic ? `${activeChannel.title} / ${activeTopic.title}` : activeChannel.title}</div>
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <form onSubmit={(e) => void runChannelSearch(e)} style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="search-input"
                    style={{ width: 190 }}
                    placeholder="Filter in channel..."
                    value={channelSearch}
                    onChange={(e) => setChannelSearch(e.target.value)}
                  />
                  <button className="btn-secondary" type="submit">Go</button>
                </form>
                <button
                  className="btn-secondary"
                  style={{ fontWeight: 800, padding: '7px 12px' }}
                  title="Channel Options"
                  onClick={() => setShowChannelOptions(true)}
                >
                  ⋮
                </button>
              </div>
            </div>

            <div className="video-grid">{channelItems.map((i) => renderCard(i, true))}</div>
            {loading && (
              <div style={{ textAlign: 'center', padding: 18, color: 'var(--text-secondary)', fontSize: 13 }}>
                Loading videos...
              </div>
            )}
            {!loading && channelItems.length === 0 && (
              <div className="empty-state">No videos found in this {activeTopic ? 'topic' : 'channel'}.</div>
            )}
            {!loading && !hasMore && channelItems.length > 0 && (
              <div style={{ textAlign: 'center', padding: 14, color: 'var(--text-secondary)', fontSize: 12 }}>
                End of channel ({channelItems.length} videos loaded)
              </div>
            )}
          </>
        )}

        {/* My List */}
        {tab === 'mylist' && searchResults === null && (
          <>
            <div className="subbar">
              <div className="subbar-title">My List ({myList.length})</div>
              {myList.length > 0 && (
                <button className="btn-secondary" onClick={async () => { await window.teleflix.clearMyList(); setMyList([]); showToast('My List cleared'); }}>
                  Clear My List
                </button>
              )}
            </div>
            {myList.length === 0 ? (
              <div className="empty-state">Your List is empty. Click ☆ on any card to bookmark it.</div>
            ) : (
              <div className="poster-grid">{myList.map((i) => renderCard(i, i.type === 'telegram_media' || i.type === 'history_group'))}</div>
            )}
          </>
        )}

        {/* Watch History */}
        {tab === 'history' && searchResults === null && (
          <>
            <div className="subbar">
              <div className="subbar-title">Watch History ({history.length})</div>
              {history.length > 0 && (
                <button className="btn-secondary" onClick={async () => { await window.teleflix.clearWatchHistory(); setHistory([]); showToast('Watch history cleared'); }}>
                  Clear History
                </button>
              )}
            </div>
            {history.length === 0 ? (
              <div className="empty-state">Watch history is empty.</div>
            ) : (
              <div className="video-grid">{history.map((i) => renderCard(i, i.type === 'telegram_media' || i.type === 'history_group'))}</div>
            )}
          </>
        )}
      </main>

      {/* Multi-Select Bottom Bar */}
      {selectionMode && (
        <div className="selection-bar">
          <button className="btn-secondary" onClick={() => { setSelectionMode(false); setSelectedMap({}); }}>✕</button>
          <div style={{ fontWeight: 700, flex: 1 }}>{selectedList.length} selected</div>
          <button
            className="btn-blue"
            onClick={() => {
              const allSelected = visibleSelectable.length > 0 && visibleSelectable.every((i) => selectedMap[i.id]);
              if (allSelected) setSelectedMap({});
              else {
                const next: Record<string, MediaItem> = {};
                visibleSelectable.forEach((i) => (next[i.id] = i));
                setSelectedMap(next);
              }
            }}
          >
            {visibleSelectable.length > 0 && visibleSelectable.every((i) => selectedMap[i.id]) ? 'Clear' : 'Select All'}
          </button>
          <button className="btn-primary" disabled={selectedList.length === 0} onClick={() => void handleBatchDownload()}>
            ↓ Download ({selectedList.length})
          </button>
        </div>
      )}

      {/* Movie / Series Details & Episode Matcher Modal */}
      {detailsMeta && (
        <div className="modal-backdrop" onClick={() => setDetailsMeta(null)}>
          <div className="modal-card" style={{ width: 'min(760px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', gap: 16, marginBottom: 14 }}>
              {detailsMeta.posterUrl && (
                <img src={detailsMeta.posterUrl} alt={detailsMeta.title} style={{ width: 120, borderRadius: 12, objectFit: 'cover' }} />
              )}
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 22, fontWeight: 800, marginBottom: 4 }}>{detailsMeta.title}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 6 }}>
                  {[detailsMeta.year, detailsMeta.rating ? `⭐ ${detailsMeta.rating}` : '', detailsMeta.genres.join(', ')].filter(Boolean).join('  •  ')}
                </div>
                <div style={{ fontSize: 13, color: '#cbd5e1', lineHeight: 1.4, marginBottom: 12 }}>{detailsMeta.overview}</div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {detailsMeta.type === 'movie' && (
                    <button
                      className="btn-primary"
                      disabled={matchingLoading}
                      onClick={() => void findStreamsFor(detailsMeta.title, detailsMeta.year)}
                    >
                      {matchingLoading ? '⏳ Searching...' : '🔍 Find Telegram Streams'}
                    </button>
                  )}
                  <button className="btn-secondary" onClick={() => setDetailsMeta(null)}>Close</button>
                </div>
              </div>
            </div>

            {detailsMeta.type !== 'series' && (streamMatches !== null || matchingLoading) && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontWeight: 700, marginBottom: 8 }}>
                  Telegram Streams for "{matchingLabel}" ({streamMatches ? streamMatches.length : '...'})
                </div>
                {matchingLoading ? (
                  <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Searching Telegram streams...</div>
                ) : !streamMatches || streamMatches.length === 0 ? (
                  <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>No matching streams found in monitored channels.</div>
                ) : (
                  streamMatches.map((m) => (
                    <div key={m.item.id} className="ep-row">
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>
                          {cleanTitle(m.item.title)}{' '}
                          {(() => {
                            const fn = (m.item.originalFileName || m.item.title || '').toLowerCase();
                            const isZip = /\.zip(\.\d{3})?$|\.z\d{2,3}$|\.rar$|\.7z(\.\d{3})?$/i.test(fn) || Boolean(m.item.rating?.toLowerCase().includes('archive'));
                            const pc = m.item.parts?.length || 0;
                            const isSplit = pc > 1 || Boolean(m.item.rating?.toLowerCase().includes('split'));
                            if (!isZip && !isSplit) return null;
                            const tag = isZip && isSplit ? `🗄️ Split ZIP (${pc})` : isZip ? '🗄️ ZIP' : `📦 Split (${pc})`;
                            return (
                              <span
                                style={{
                                  marginLeft: 6,
                                  padding: '1px 6px',
                                  borderRadius: 5,
                                  background: isZip ? 'rgba(245,158,11,0.22)' : 'rgba(59,130,246,0.22)',
                                  color: isZip ? '#fcd34d' : '#93c5fd',
                                  fontSize: 10.5,
                                  fontWeight: 700
                                }}
                              >
                                {tag}
                              </span>
                            );
                          })()}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--success)' }}>
                          {m.quality} • {fmtBytes(m.item.fileSize)} • {m.channelTitle} • Match {m.score}
                        </div>
                      </div>
                      <button className="btn-primary" style={{ padding: '6px 10px' }} onClick={() => void handleCardClick(m.item)}>▶ Play</button>
                      <button className="btn-blue" style={{ padding: '6px 10px' }} onClick={() => requestDownload(m.item)}>↓</button>
                    </div>
                  ))
                )}
              </div>
            )}

            {detailsMeta.type === 'series' && Object.keys(detailsMeta.seasons).length > 0 && (
              <>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                  {Object.keys(detailsMeta.seasons).map(Number).sort((a, b) => a - b).map((s) => (
                    <button key={s} className={`pill-btn ${activeSeason === s ? 'active' : ''}`} onClick={() => setActiveSeason(s)}>
                      Season {s}
                    </button>
                  ))}
                </div>
                {(detailsMeta.seasons[activeSeason] || []).map((ep: EpisodeItem) => {
                  const epKey = `${ep.season}_${ep.episode}`;
                  const isEpActive = matchingEpisodeKey === epKey;
                  return (
                    <div key={ep.id} style={{ marginBottom: 8 }}>
                      <div className="ep-row" style={{ marginBottom: isEpActive && (matchingLoading || streamMatches !== null) ? 4 : 0 }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 13, fontWeight: 600 }}>
                            E{String(ep.episode).padStart(2, '0')} • {ep.title}
                          </div>
                          {ep.overview && <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{ep.overview}</div>}
                        </div>
                        <button
                          className="btn-blue"
                          disabled={matchingLoading && isEpActive}
                          onClick={() => void findStreamsFor(detailsMeta.title, detailsMeta.year, ep.season, ep.episode)}
                        >
                          {matchingLoading && isEpActive ? '⏳ Searching...' : 'Find Streams'}
                        </button>
                      </div>

                      {isEpActive && (streamMatches !== null || matchingLoading) && (
                        <div
                          style={{
                            marginLeft: 12,
                            marginTop: 4,
                            marginBottom: 8,
                            padding: '8px 10px',
                            borderLeft: '3px solid var(--accent-blue)',
                            background: 'rgba(15, 23, 42, 0.55)',
                            borderRadius: '0 10px 10px 0'
                          }}
                        >
                          <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6, color: '#93c5fd' }}>
                            Telegram Streams for "{matchingLabel}" ({streamMatches ? streamMatches.length : '...'})
                          </div>
                          {matchingLoading ? (
                            <div style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>Searching Telegram streams...</div>
                          ) : !streamMatches || streamMatches.length === 0 ? (
                            <div style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>No matching streams found in monitored channels.</div>
                          ) : (
                            streamMatches.map((m) => (
                              <div key={m.item.id} className="ep-row" style={{ background: 'rgba(30, 41, 59, 0.65)', marginBottom: 6 }}>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                                    {cleanTitle(m.item.title)}{' '}
                                    {(() => {
                                      const fn = (m.item.originalFileName || m.item.title || '').toLowerCase();
                                      const isZip = /\.zip(\.\d{3})?$|\.z\d{2,3}$|\.rar$|\.7z(\.\d{3})?$/i.test(fn) || Boolean(m.item.rating?.toLowerCase().includes('archive'));
                                      const pc = m.item.parts?.length || 0;
                                      const isSplit = pc > 1 || Boolean(m.item.rating?.toLowerCase().includes('split'));
                                      if (!isZip && !isSplit) return null;
                                      const tag = isZip && isSplit ? `🗄️ Split ZIP (${pc})` : isZip ? '🗄️ ZIP' : `📦 Split (${pc})`;
                                      return (
                                        <span
                                          style={{
                                            marginLeft: 6,
                                            padding: '1px 6px',
                                            borderRadius: 5,
                                            background: isZip ? 'rgba(245,158,11,0.22)' : 'rgba(59,130,246,0.22)',
                                            color: isZip ? '#fcd34d' : '#93c5fd',
                                            fontSize: 10.5,
                                            fontWeight: 700
                                          }}
                                        >
                                          {tag}
                                        </span>
                                      );
                                    })()}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: 'var(--success)' }}>
                                    {m.quality} • {fmtBytes(m.item.fileSize)} • {m.channelTitle} • Match {m.score}
                                  </div>
                                </div>
                                <button className="btn-primary" style={{ padding: '6px 10px' }} onClick={() => void handleCardClick(m.item)}>▶ Play</button>
                                <button className="btn-blue" style={{ padding: '6px 10px' }} onClick={() => requestDownload(m.item)}>↓</button>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}

      {/* Resume Playback Prompt Modal */}
      {resumePrompt && (
        <div className="modal-backdrop" onClick={() => setResumePrompt(null)}>
          <div className="modal-card" style={{ width: 'min(440px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 8 }}>▶ Resume Playback</div>
            <div style={{ fontSize: 13, color: '#cbd5e1', marginBottom: 16 }}>
              You previously watched <b>{cleanTitle(resumePrompt.item.title)}</b> up to <b>{fmtTime(resumePrompt.positionMs)}</b>.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn-secondary" onClick={() => setResumePrompt(null)}>Cancel</button>
              <button
                className="btn-secondary"
                onClick={async () => {
                  const target = resumePrompt.item;
                  setResumePrompt(null);
                  await window.teleflix.resetResumePoint(target.id);
                  await doLaunchPlay(target, 0);
                }}
              >
                Start Over
              </button>
              <button
                className="btn-primary"
                onClick={async () => {
                  const target = resumePrompt;
                  setResumePrompt(null);
                  await doLaunchPlay(target.item, target.positionMs);
                }}
              >
                Resume ({fmtTime(resumePrompt.positionMs)})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Split Video Parts Dialog (matches Android showGroupPartsSelectionDialog) */}
      {partsPickerItem && partsPickerItem.parts && (
        <div className="modal-backdrop" onClick={() => setPartsPickerItem(null)}>
          <div className="modal-card" style={{ width: 'min(620px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="subbar">
              <div>
                <div style={{ fontWeight: 700, fontSize: 17 }}>📦 {cleanTitle(partsPickerItem.title)}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Split Video Pack • {partsPickerItem.parts.length} parts • {fmtBytes(partsPickerItem.fileSize)}
                </div>
              </div>
              <button className="btn-secondary" onClick={() => setPartsPickerItem(null)}>Close</button>
            </div>

            <div
              className="sheet-action"
              onClick={async () => {
                const target = partsPickerItem;
                setPartsPickerItem(null);
                await launchPlayWithResumeCheck(target);
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(229,9,20,0.2)', color: '#f87171' }}>▶</div>
              <div>
                <div style={{ fontWeight: 700 }}>Stream Full Combined Video</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Seamlessly plays all {partsPickerItem.parts.length} parts in order ({fmtBytes(partsPickerItem.fileSize)})
                </div>
              </div>
            </div>

            <div
              className="sheet-action"
              onClick={() => {
                const target = partsPickerItem;
                setPartsPickerItem(null);
                setSplitModal({ item: target, reverseOrder: false });
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(34,197,94,0.2)', color: '#4ade80' }}>↓</div>
              <div>
                <div style={{ fontWeight: 700 }}>Download Full Combined Video</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Choose combine, separate parts, or reverse order
                </div>
              </div>
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 600, margin: '12px 0 8px' }}>
              INDIVIDUAL PARTS ({partsPickerItem.parts.length})
            </div>

            <div style={{ maxHeight: '42vh', overflowY: 'auto' }}>
              {partsPickerItem.parts.map((part, idx) => (
                <div key={`${part.chatId}_${part.messageId}_${idx}`} className="ep-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      Part {idx + 1} • {cleanTitle(part.fileName)}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--success)' }}>
                      {fmtBytes(part.fileSize)}
                    </div>
                  </div>
                  <button
                    className="btn-primary"
                    style={{ padding: '6px 10px' }}
                    onClick={async () => {
                      setPartsPickerItem(null);
                      const singleItem: MediaItem = {
                        ...partsPickerItem,
                        id: `single_${part.chatId}_${part.messageId}`,
                        title: part.fileName,
                        originalFileName: part.fileName,
                        fileSize: part.fileSize,
                        fileId: part.fileId,
                        messageId: part.messageId,
                        chatId: part.chatId,
                        streamUrl: undefined,
                        parts: undefined
                      };
                      await launchPlayWithResumeCheck(singleItem);
                    }}
                  >
                    ▶ Play
                  </button>
                  <button
                    className="btn-blue"
                    style={{ padding: '6px 10px' }}
                    onClick={() => {
                      void window.teleflix.enqueueDownload(partsPickerItem, { mode: 'separate', singlePart: part });
                      showToast(`Queued Part ${idx + 1} for download`);
                    }}
                  >
                    ↓
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Compressed ZIP / Non-Streamable Archive Warning Dialog (matches Android) */}
      {compressedZipWarning && (() => {
        const { item, method } = compressedZipWarning;
        const pc = item.parts?.length || 0;
        const [methodName, descText] =
          method === 8
            ? ['DEFLATE', 'This archive uses DEFLATE compression, which video players cannot stream directly over the network.']
            : method === 14
            ? ['LZMA', 'This archive uses LZMA compression, which video players cannot stream directly over the network.']
            : method === 12
            ? ['BZIP2', 'This archive uses BZIP2 compression, which video players cannot stream directly over the network.']
            : method === 999
            ? ['Non-Streamable', 'This file is a compressed archive without raw video stream headers, so players may treat it as broken audio.']
            : [`Method ${method}`, `This file uses compression method ${method} and cannot be streamed directly.`];

        return (
          <div className="modal-backdrop" onClick={() => setCompressedZipWarning(null)}>
            <div className="modal-card" style={{ width: 'min(480px, 100%)', textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
              <div style={{ fontSize: 40, marginBottom: 8 }}>📦</div>
              <div style={{ fontWeight: 800, fontSize: 18, marginBottom: 6 }}>Compressed Archive</div>
              <div
                style={{
                  display: 'inline-block',
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: 'rgba(245, 158, 11, 0.2)',
                  color: '#fcd34d',
                  fontSize: 11.5,
                  fontWeight: 700,
                  marginBottom: 10
                }}
              >
                {pc > 1 ? `${methodName} • ${pc} Parts` : methodName}
              </div>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>{cleanTitle(item.title)}</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.45, marginBottom: 16 }}>
                {descText} Download it to extract and watch offline.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <button
                  className="btn-primary"
                  onClick={() => {
                    const target = item;
                    setCompressedZipWarning(null);
                    requestDownload(target);
                  }}
                >
                  ↓ Download Archive ({fmtBytes(item.fileSize)})
                </button>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    const target = item;
                    setCompressedZipWarning(null);
                    await launchPlayWithResumeCheck(target);
                  }}
                >
                  ▶ Try Streaming Anyway
                </button>
                <button className="btn-secondary" onClick={() => setCompressedZipWarning(null)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Split-Pack Download Options Modal */}
      {splitModal && (
        <div className="modal-backdrop" onClick={() => setSplitModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 4 }}>📦 Split Pack Download Options</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 12 }}>
              {cleanTitle(splitModal.item.title)} • {splitModal.item.parts?.length} parts • {fmtBytes(splitModal.item.fileSize)}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 14, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={splitModal.reverseOrder}
                onChange={(e) => setSplitModal({ ...splitModal, reverseOrder: e.target.checked })}
              />
              Reverse part order before combining / downloading
            </label>
            <div
              className="sheet-action"
              onClick={() => {
                void window.teleflix.enqueueDownload(splitModal.item, { mode: 'combine', reverseOrder: splitModal.reverseOrder });
                showToast('Queued combined split-pack download');
                setSplitModal(null);
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(229,9,20,0.2)', color: '#f87171' }}>⚡</div>
              <div>
                <div style={{ fontWeight: 600 }}>Combine & Save as 1 Video File</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Downloads all parts and merges sequentially</div>
              </div>
            </div>
            <div
              className="sheet-action"
              onClick={() => {
                void window.teleflix.enqueueDownload(splitModal.item, { mode: 'separate', reverseOrder: splitModal.reverseOrder });
                showToast(`Queued ${splitModal.item.parts?.length} separate parts`);
                setSplitModal(null);
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(59,130,246,0.2)', color: '#60a5fa' }}>📂</div>
              <div>
                <div style={{ fontWeight: 600 }}>Download Parts Separately</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Saves each part as its own file</div>
              </div>
            </div>
            <button className="btn-secondary" style={{ width: '100%', marginTop: 6 }} onClick={() => setSplitModal(null)}>Cancel</button>
          </div>
        </div>
      )}

      {/* Context Action Sheet Modal */}
      {contextItem && (
        <div className="modal-backdrop" onClick={() => setContextItem(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>{cleanTitle(contextItem.title)}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 14 }}>
              {[contextItem.year, contextItem.rating].filter(Boolean).join(' • ') || contextItem.type}
            </div>

            {contextItem.type !== 'channel' && contextItem.type !== 'topic' && (
              <div className="sheet-action" onClick={() => { setSelectionMode(true); setSelectedMap({ [contextItem.id]: contextItem }); setContextItem(null); }}>
                <div className="action-icon" style={{ background: 'rgba(59,130,246,0.2)', color: '#60a5fa' }}>☑</div>
                <div>
                  <div style={{ fontWeight: 600 }}>Select Multiple Videos</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Pick multiple videos to batch download</div>
                </div>
              </div>
            )}

            {(contextItem.type === 'telegram_media' || contextItem.type === 'history_group') && (
              <div className="sheet-action" onClick={() => { const t = contextItem; setContextItem(null); requestDownload(t); }}>
                <div className="action-icon" style={{ background: 'rgba(34,197,94,0.2)', color: '#4ade80' }}>↓</div>
                <div>
                  <div style={{ fontWeight: 600 }}>Download This Video</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Save offline via TDLib</div>
                </div>
              </div>
            )}

            {contextItem.streamUrl && (
              <div className="sheet-action" onClick={() => { setLinkModal({ title: cleanTitle(contextItem.title), url: contextItem.streamUrl! }); setContextItem(null); }}>
                <div className="action-icon" style={{ background: 'rgba(59,130,246,0.2)', color: '#60a5fa' }}>🔗</div>
                <div>
                  <div style={{ fontWeight: 600 }}>Copy / View Stream Link</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Local on-device proxy URL</div>
                </div>
              </div>
            )}

            <div className="sheet-action" onClick={() => { setInfoModal(contextItem); setContextItem(null); }}>
              <div className="action-icon" style={{ background: 'rgba(156,163,175,0.2)', color: '#cbd5e1' }}>i</div>
              <div>
                <div style={{ fontWeight: 600 }}>File / Media Info</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Filename, size, IDs & parts</div>
              </div>
            </div>

            {tab === 'history' && (
              <div className="sheet-action danger" onClick={async () => { setHistory(await window.teleflix.removeWatchHistory(contextItem.id)); setContextItem(null); showToast('Removed from Watch History'); }}>
                <div className="action-icon" style={{ background: 'rgba(229,9,20,0.25)', color: '#f87171' }}>🗑</div>
                <div>
                  <div style={{ fontWeight: 600, color: '#fca5a5' }}>Remove from Watch History</div>
                  <div style={{ fontSize: 11.5, color: '#fca5a5' }}>Also resets saved resume progress</div>
                </div>
              </div>
            )}

            <button className="btn-secondary" style={{ width: '100%', marginTop: 6 }} onClick={() => setContextItem(null)}>Cancel</button>
          </div>
        </div>
      )}

      {/* Stream Link Modal */}
      {linkModal && (
        <div className="modal-backdrop" onClick={() => setLinkModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>🔗 Stream Link</div>
            <div className="mono-box">{linkModal.url}</div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn-secondary" onClick={() => setLinkModal(null)}>Close</button>
              <button className="btn-primary" onClick={async () => { await window.teleflix.copyText(linkModal.url); showToast('Stream link copied'); setLinkModal(null); }}>Copy Link</button>
            </div>
          </div>
        </div>
      )}

      {/* File / Media Info Modal */}
      {infoModal && (
        <div className="modal-backdrop" onClick={() => setInfoModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>ℹ️ File / Media Info</div>
            <div className="mono-box">
              {[
                `Title: ${infoModal.title}`,
                infoModal.originalFileName ? `File: ${infoModal.originalFileName}` : '',
                `Type: ${infoModal.type}`,
                infoModal.fileSize ? `Size: ${fmtBytes(infoModal.fileSize)} (${infoModal.fileSize.toLocaleString()} bytes)` : '',
                infoModal.mimeType ? `MIME: ${infoModal.mimeType}` : '',
                infoModal.chatId ? `Chat ID: ${infoModal.chatId}` : '',
                infoModal.messageId ? `Message ID: ${infoModal.messageId}` : '',
                infoModal.fileId ? `File ID: ${infoModal.fileId}` : '',
                infoModal.parts && infoModal.parts.length > 0
                  ? `\nParts (${infoModal.parts.length}):\n` + infoModal.parts.map((p, idx) => `  ${idx + 1}. ${p.fileName} (${fmtBytes(p.fileSize)})`).join('\n')
                  : '',
                infoModal.overview ? `\nDetails:\n${infoModal.overview}` : ''
              ].filter(Boolean).join('\n')}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn-secondary" onClick={() => setInfoModal(null)}>Close</button>
              <button className="btn-primary" onClick={async () => { await window.teleflix.copyText(JSON.stringify(infoModal, null, 2)); showToast('Media info copied'); }}>Copy Info</button>
            </div>
          </div>
        </div>
      )}

      {/* Downloads Modal */}
      {showDownloads && (
        <div className="modal-backdrop" onClick={() => setShowDownloads(false)}>
          <div className="modal-card" style={{ width: 'min(640px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="subbar">
              <div style={{ fontWeight: 700, fontSize: 17 }}>Downloads ({downloads.length})</div>
              <div style={{ display: 'flex', gap: 8 }}>
                {downloads.length > 0 && <button className="btn-secondary" onClick={() => void window.teleflix.clearAllDownloads()}>Clear All</button>}
                <button className="btn-secondary" onClick={() => setShowDownloads(false)}>Close</button>
              </div>
            </div>
            {downloads.length === 0 ? (
              <div className="empty-state">No downloads yet.</div>
            ) : (
              downloads.map((d) => {
                const pct = d.totalBytes > 0 ? Math.min(100, Math.round((d.downloadedBytes / d.totalBytes) * 100)) : 0;
                return (
                  <div key={d.id} className="dl-row">
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{cleanTitle(d.title)}</div>
                      <div style={{ fontSize: 12, color: d.status === 'completed' ? 'var(--success)' : 'var(--text-secondary)' }}>
                        {d.status.toUpperCase()} {d.status === 'downloading' ? `• ${fmtBytes(d.speedBytesPerSec)}/s` : ''}
                      </div>
                    </div>
                    <div className="progress-track"><div className="progress-fill" style={{ width: `${d.status === 'completed' ? 100 : pct}%` }} /></div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                      <span style={{ color: 'var(--text-secondary)' }}>{fmtBytes(d.downloadedBytes)} / {fmtBytes(d.totalBytes)} ({pct}%){d.error ? ` • ${d.error}` : ''}</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {(d.status === 'downloading' || d.status === 'queued') && <button className="btn-secondary" onClick={() => void window.teleflix.pauseDownload(d.id)}>Pause</button>}
                        {(d.status === 'paused' || d.status === 'failed') && <button className="btn-blue" onClick={() => void window.teleflix.resumeDownload(d.id)}>Resume</button>}
                        {d.status === 'completed' && <button className="btn-blue" onClick={() => void window.teleflix.showInFolder(d.outputPath)}>Show File</button>}
                        <button className="btn-secondary" onClick={() => void window.teleflix.removeDownload(d.id, false)}>Remove</button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Settings & TDLib Login Modal */}
      {showSettings && settings && (
        <div className="modal-backdrop" onClick={() => setShowSettings(false)}>
          <div className="modal-card" style={{ width: 'min(640px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="subbar">
              <div style={{ fontWeight: 700, fontSize: 17 }}>TELEGRAM & TDLIB SETTINGS</div>
              <button className="btn-secondary" onClick={() => setShowSettings(false)}>Close</button>
            </div>

            {/* 1. Teleflix Login & Account */}
            <div style={{ padding: 14, borderRadius: 14, background: 'var(--card)', border: '1px solid var(--stroke)', marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>👤 Teleflix Login & Account</div>
              <div style={{ fontSize: 12.5, marginBottom: 6 }}>
                TDLib Status: <span style={{ color: auth.state === 'ready' ? 'var(--success)' : 'var(--warning)', fontWeight: 700 }}>{auth.state}</span>
              </div>
              {auth.user && (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 8 }}>
                  Logged in as {auth.user.firstName} {auth.user.lastName || ''} {auth.user.username ? `(@${auth.user.username})` : ''}
                </div>
              )}
              {auth.message && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8 }}>{auth.message}</div>}

              {(auth.state === 'unconfigured' || auth.state === 'error' || auth.state === 'closed') && (
                <>
                  <div className="field"><label>Telegram API ID (my.telegram.org)</label><input value={apiIdInput} onChange={(e) => setApiIdInput(e.target.value)} /></div>
                  <div className="field"><label>Telegram API Hash</label><input value={apiHashInput} onChange={(e) => setApiHashInput(e.target.value)} /></div>
                  <button
                    className="btn-primary"
                    onClick={() => {
                      const parsedId = parseInt(apiIdInput.trim(), 10);
                      if (!parsedId || !apiHashInput.trim()) {
                        showToast('Enter a valid numeric API ID and API Hash');
                        return;
                      }
                      void window.teleflix.initTdlib(parsedId, apiHashInput.trim());
                    }}
                  >
                    Connect TDLib
                  </button>
                </>
              )}
              {auth.state === 'wait_phone' && (
                <div className="field" style={{ marginTop: 10 }}>
                  <label>Phone Number</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input value={phoneInput} onChange={(e) => setPhoneInput(e.target.value)} placeholder="+1234567890" />
                    <button className="btn-primary" onClick={() => void window.teleflix.sendPhone(phoneInput)}>Send</button>
                  </div>
                </div>
              )}
              {auth.state === 'wait_code' && (
                <div className="field" style={{ marginTop: 10 }}>
                  <label>Verification Code</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input value={codeInput} onChange={(e) => setCodeInput(e.target.value)} placeholder="12345" />
                    <button className="btn-primary" onClick={() => void window.teleflix.sendCode(codeInput)}>Verify</button>
                  </div>
                </div>
              )}
              {auth.state === 'wait_password' && (
                <div className="field" style={{ marginTop: 10 }}>
                  <label>2FA Password</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input type="password" value={passwordInput} onChange={(e) => setPasswordInput(e.target.value)} />
                    <button className="btn-primary" onClick={() => void window.teleflix.sendPassword(passwordInput)}>Submit</button>
                  </div>
                </div>
              )}
              {auth.state === 'ready' && (
                <button className="btn-secondary" onClick={() => void window.teleflix.logout()}>Log Out of Telegram</button>
              )}
            </div>

            {/* 2. Download Location & Storage */}
            <div style={{ padding: 14, borderRadius: 14, background: 'var(--card)', border: '1px solid var(--stroke)', marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>📁 Download Location & Storage</div>
              <div className="field">
                <label>Download Folder</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input value={settings.downloadDir} readOnly />
                  <button
                    className="btn-secondary"
                    onClick={async () => {
                      const folder = await window.teleflix.pickFolder();
                      if (folder) setSettings(await window.teleflix.updateSettings({ downloadDir: folder }));
                    }}
                  >
                    Browse
                  </button>
                  <button
                    className="btn-blue"
                    onClick={() => void window.teleflix.showInFolder(settings.downloadDir)}
                  >
                    Open
                  </button>
                </div>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Max Concurrent Downloads</label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={settings.maxConcurrentDownloads}
                  onChange={async (e) => {
                    const n = Math.max(1, Math.min(6, parseInt(e.target.value, 10) || 2));
                    setSettings(await window.teleflix.updateSettings({ maxConcurrentDownloads: n }));
                  }}
                />
              </div>
            </div>

            {/* 3. Video Playback & Startup */}
            <div style={{ padding: 14, borderRadius: 14, background: 'var(--card)', border: '1px solid var(--stroke)', marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>▶ Video Playback & Startup</div>
              <div className="field">
                <label>Preferred External Player</label>
                <select
                  value={settings.preferredPlayer}
                  onChange={async (e) => {
                    setSettings(await window.teleflix.updateSettings({ preferredPlayer: e.target.value as AppSettings['preferredPlayer'] }));
                  }}
                >
                  <option value="auto">Auto (MPV → VLC → System)</option>
                  <option value="mpv">MPV Player (with auto resume sync)</option>
                  <option value="vlc">VLC Media Player</option>
                  <option value="custom">Custom Executable</option>
                  <option value="system">System Default</option>
                </select>
              </div>
              <div className="field">
                <label>Custom Player Executable</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input value={settings.customPlayerPath} readOnly placeholder="Not selected" />
                  <button
                    className="btn-secondary"
                    onClick={async () => {
                      const exe = await window.teleflix.pickExecutable();
                      if (exe) setSettings(await window.teleflix.updateSettings({ customPlayerPath: exe, preferredPlayer: 'custom' }));
                    }}
                  >
                    Browse
                  </button>
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={settings.alwaysResume}
                  onChange={async (e) => setSettings(await window.teleflix.updateSettings({ alwaysResume: e.target.checked }))}
                />
                Always auto-resume playback without asking
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={settings.autoClearCacheOnExit ?? true}
                  onChange={async (e) => setSettings(await window.teleflix.updateSettings({ autoClearCacheOnExit: e.target.checked }))}
                />
                Auto-clear stream cache when player exits
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={Boolean(settings.defaultOpenChannels)}
                  onChange={async (e) => setSettings(await window.teleflix.updateSettings({ defaultOpenChannels: e.target.checked }))}
                />
                Open Monitored Channels as default page on launch
              </label>
              <div className="field" style={{ marginTop: 8, marginBottom: 8 }}>
                <label>Pre-fetch RAM Buffer (Look-Ahead Window)</label>
                <select
                  value={settings.prefetchBufferMb || 32}
                  onChange={async (e) => {
                    const mb = parseInt(e.target.value, 10) || 32;
                    setSettings(await window.teleflix.updateSettings({ prefetchBufferMb: mb }));
                  }}
                >
                  <option value={5}>5 MB (Low RAM)</option>
                  <option value={10}>10 MB</option>
                  <option value={20}>20 MB</option>
                  <option value={32}>32 MB (Default — Same as Mobile)</option>
                  <option value={50}>50 MB (Smooth 4K)</option>
                  <option value={100}>100 MB (Ultra Smooth)</option>
                  <option value={102400}>100 GB (Full Buffer)</option>
                </select>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(settings.launchOnStartup)}
                  onChange={async (e) => setSettings(await window.teleflix.updateSettings({ launchOnStartup: e.target.checked }))}
                />
                Launch Teleflix automatically on Windows startup
              </label>
            </div>

            {/* 4. Background Service & Execution */}
            <div style={{ padding: 14, borderRadius: 14, background: 'var(--card)', border: '1px solid var(--stroke)', marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>⚙ Background Service & Execution</div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 4 }}>
                <input
                  type="checkbox"
                  checked={Boolean(settings.runInBackground)}
                  onChange={async (e) => setSettings(await window.teleflix.updateSettings({ runInBackground: e.target.checked }))}
                />
                Keep streaming proxy & downloads running in background
              </label>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Monitored channels active for automatic stream matching: <b>{settings.monitoredChannels.length}</b>
                </div>
                <button
                  className="btn-blue"
                  style={{ padding: '5px 10px', fontSize: 11.5 }}
                  onClick={() => {
                    setPickerSearch('');
                    setShowChannelPicker(true);
                    if (auth.state === 'ready' && channels.length === 0) {
                      void window.teleflix.listChannels().then(setChannels);
                    }
                  }}
                >
                  + Pick Channels
                </button>
              </div>
            </div>

            {/* 5. App Cache, Storage & Watch History */}
            <div style={{ padding: 14, borderRadius: 14, background: 'var(--card)', border: '1px solid var(--stroke)', marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>🧹 App Cache, Storage & Watch History</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
                Cache: <b style={{ color: '#fff' }}>{fmtBytes(cacheSizeBytes)}</b>  •  TDLib Data: <b style={{ color: '#fff' }}>{fmtBytes(tdlibDbBytes)}</b>  •  Other: <b style={{ color: '#fff' }}>{fmtBytes(otherDataBytes)}</b>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    const res = await window.teleflix.clearCache(false);
                    const b = await window.teleflix.getStorageBreakdown();
                    setCacheSizeBytes(b.cacheBytes);
                    setTdlibDbBytes(b.tdlibDbBytes);
                    setOtherDataBytes(b.otherBytes);
                    showToast(`Cleared ${fmtBytes(res.freedBytes)} video cache (posters kept)`);
                  }}
                >
                  Clear Video Cache
                </button>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    const res = await window.teleflix.clearCache(true);
                    const b = await window.teleflix.getStorageBreakdown();
                    setCacheSizeBytes(b.cacheBytes);
                    setTdlibDbBytes(b.tdlibDbBytes);
                    setOtherDataBytes(b.otherBytes);
                    showToast(`Cleared ${fmtBytes(res.freedBytes)} cache & posters`);
                  }}
                >
                  Clear All Cache & Posters
                </button>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    await window.teleflix.clearWatchHistory();
                    setHistory([]);
                    showToast('Watch History & resume points cleared');
                  }}
                >
                  Clear Watch History
                </button>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    await window.teleflix.clearMyList();
                    setMyList([]);
                    showToast('My List cleared');
                  }}
                >
                  Clear My List
                </button>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    await window.teleflix.clearAllDownloads();
                    showToast('Download list cleared');
                  }}
                >
                  Clear Downloads
                </button>
              </div>
            </div>

            {/* 6. Diagnostic & Streaming Logs */}
            <div style={{ padding: 14, borderRadius: 14, background: 'var(--card)', border: '1px solid var(--stroke)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>📋 Diagnostic & Streaming Logs</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>View, refresh, clear, or copy TDLib & proxy logs</div>
              </div>
              <button
                className="btn-blue"
                onClick={async () => {
                  setLogs(await window.teleflix.getLogs());
                  setShowLogs(true);
                }}
              >
                Open Logs
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Channel Options Modal (matches Android showChannelOptionsMenu) */}
      {showChannelOptions && activeChannel && (
        <div className="modal-backdrop" onClick={() => setShowChannelOptions(false)}>
          <div className="modal-card" style={{ width: 'min(480px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 2 }}>Channel Options</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 14 }}>
              {activeTopic ? `${activeChannel.title} / ${activeTopic.title}` : activeChannel.title}
            </div>

            <div
              className="sheet-action"
              onClick={async () => {
                setShowChannelOptions(false);
                if (!activeChannel.chatId) return;
                setChannelSearch('');
                setLoading(true);
                try {
                  const res = await window.teleflix.fetchChannelMedia(
                    activeChannel.chatId,
                    0,
                    80,
                    activeTopic?.topicId || 0,
                    ''
                  );
                  setChannelItems(res.items);
                  setLastMsgId(res.lastMessageId);
                  setHasMore(res.hasMore);
                } finally {
                  setLoading(false);
                }
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(52,199,89,0.18)', color: '#4ade80' }}>🔄</div>
              <div>
                <div style={{ fontWeight: 600 }}>Refresh Channel</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Fetch newest & latest video files</div>
              </div>
            </div>

            <div
              className="sheet-action"
              onClick={async () => {
                setShowChannelOptions(false);
                if (!activeChannel.chatId) return;
                setLoading(true);
                try {
                  const res = await window.teleflix.fetchFromBeginning(activeChannel.chatId, activeTopic?.topicId || 0);
                  setChannelItems(res.items);
                  setLastMsgId(res.lastMessageId);
                  setHasMore(res.hasMore);
                  showToast('Jumped to oldest messages');
                } finally {
                  setLoading(false);
                }
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(255,59,48,0.18)', color: '#f87171' }}>🔖</div>
              <div>
                <div style={{ fontWeight: 600 }}>Go to the Beginning</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Jump to the oldest messages in this channel</div>
              </div>
            </div>

            <div
              className="sheet-action"
              onClick={() => {
                setShowChannelOptions(false);
                setShowChannelSearch(true);
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(0,122,255,0.2)', color: '#60a5fa' }}>🔍</div>
              <div>
                <div style={{ fontWeight: 600 }}>Search This Channel</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Search video & audio files in this channel</div>
              </div>
            </div>

            <div
              className="sheet-action"
              onClick={async () => {
                setShowChannelOptions(false);
                if (!activeChannel.chatId) return;
                const pins = await window.teleflix.fetchPinnedMedia(activeChannel.chatId, activeTopic?.topicId || 0);
                setPinnedItems(pins);
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(175,82,222,0.2)', color: '#c084fc' }}>📌</div>
              <div>
                <div style={{ fontWeight: 600 }}>Pinned Messages (Video / Audio)</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Jump to pinned video & audio messages</div>
              </div>
            </div>

            <div
              className="sheet-action"
              onClick={() => {
                setShowChannelOptions(false);
                setSelectionMode((prev) => !prev);
                setSelectedMap({});
              }}
            >
              <div className="action-icon" style={{ background: 'rgba(59,130,246,0.2)', color: '#60a5fa' }}>☑</div>
              <div>
                <div style={{ fontWeight: 600 }}>{selectionMode ? 'Exit Multi-Select' : 'Select Multiple Videos'}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Pick multiple videos to batch download</div>
              </div>
            </div>

            <button className="btn-secondary" style={{ width: '100%', marginTop: 6 }} onClick={() => setShowChannelOptions(false)}>Cancel</button>
          </div>
        </div>
      )}

      {/* Search This Channel Modal */}
      {showChannelSearch && activeChannel && (
        <div className="modal-backdrop" onClick={() => setShowChannelSearch(false)}>
          <div className="modal-card" style={{ width: 'min(460px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 12 }}>
              🔍 Search in {activeTopic?.title || activeChannel.title}
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const q = channelSearch.trim();
                if (!q || !activeChannel.chatId) return;
                setShowChannelSearch(false);
                setLoading(true);
                try {
                  const res = await window.teleflix.fetchChannelMedia(
                    activeChannel.chatId,
                    0,
                    100,
                    activeTopic?.topicId || 0,
                    q
                  );
                  setChannelItems(res.items);
                  setLastMsgId(res.lastMessageId);
                  setHasMore(false);
                  showToast(res.items.length > 0 ? `Found ${res.items.length} result(s) for "${q}"` : `No results matching "${q}"`);
                } finally {
                  setLoading(false);
                }
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <input
                className="text-input"
                autoFocus
                placeholder="Enter keyword, movie name, episode..."
                value={channelSearch}
                onChange={(e) => setChannelSearch(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                {channelSearch && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={async () => {
                      setChannelSearch('');
                      setShowChannelSearch(false);
                      await openChannel(activeChannel, activeTopic || undefined);
                    }}
                  >
                    Clear Search
                  </button>
                )}
                <button type="button" className="btn-secondary" onClick={() => setShowChannelSearch(false)}>Cancel</button>
                <button type="submit" className="btn-primary">Search Channel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pinned Messages Modal (matches Android list picker — jumps to message in channel) */}
      {pinnedItems !== null && (
        <div className="modal-backdrop" onClick={() => setPinnedItems(null)}>
          <div className="modal-card" style={{ width: 'min(640px, 100%)', maxHeight: '84vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
            <div className="subbar">
              <div style={{ fontWeight: 700, fontSize: 17 }}>
                📌 Pinned Messages in {activeTopic?.title || activeChannel?.title || 'Channel'} ({pinnedItems.length})
              </div>
              <button className="btn-secondary" onClick={() => setPinnedItems(null)}>Close</button>
            </div>
            {pinnedItems.length === 0 ? (
              <div className="empty-state">No pinned video or audio messages found in this channel.</div>
            ) : (
              <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                {pinnedItems.map((i) => {
                  const isAudio = (i.mimeType || '').startsWith('audio/') || /\.(mp3|flac|aac|ogg|opus|wav|wma|m4a|alac|aiff|ape|wv)$/i.test(i.originalFileName || i.title);
                  const sizeMb = i.fileSize ? `${(i.fileSize / 1048576).toFixed(1)} MB` : '';
                  const sub = [isAudio ? 'Audio' : (i.parts && i.parts.length > 1 ? `Split Pack (${i.parts.length} parts)` : 'Video'), sizeMb].filter(Boolean).join(' • ');
                  return (
                    <div
                      key={i.id}
                      className="sheet-action"
                      style={{ padding: 10, borderRadius: 12 }}
                      onClick={async () => {
                        setPinnedItems(null);
                        if (!activeChannel?.chatId) return;
                        const targetMsgId = i.messageId || i.parts?.[0]?.messageId || 0;
                        if (!targetMsgId) return;
                        setLoading(true);
                        try {
                          const res = await window.teleflix.fetchMediaAroundMessage(
                            activeChannel.chatId,
                            targetMsgId,
                            activeTopic?.topicId || 0
                          );
                          if (res.items.length > 0) {
                            setChannelItems(res.items);
                            setLastMsgId(res.lastMessageId);
                            setHasMore(res.hasMore);
                            setChannelSearch('');
                            showToast('Jumped to pinned message 📌');
                            setTimeout(() => {
                              const el = document.querySelector(`[data-media-id="${CSS.escape(i.id)}"]`);
                              el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            }, 120);
                          } else {
                            showToast('Could not locate pinned message in list');
                          }
                        } finally {
                          setLoading(false);
                        }
                      }}
                    >
                      <div style={{ width: 4, alignSelf: 'stretch', borderRadius: 2, background: isAudio ? '#34d399' : '#c084fc' }} />
                      {i.posterUrl ? (
                        <img src={i.posterUrl} alt="" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 10, flexShrink: 0 }} />
                      ) : (
                        <div style={{ width: 48, height: 48, borderRadius: 10, background: '#252a38', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {isAudio ? '🎵' : '🎬'}
                        </div>
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.title}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>{sub}</div>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', fontSize: 20, fontWeight: 700, paddingLeft: 6 }}>›</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Channel Picker Modal (select which Telegram channels appear in Channels tab) */}
      {showChannelPicker && (
        <div className="modal-backdrop" onClick={() => setShowChannelPicker(false)}>
          <div className="modal-card" style={{ width: 'min(600px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="subbar">
              <div style={{ fontWeight: 700, fontSize: 17 }}>Pick Monitored Channels ({settings?.monitoredChannels.length || 0})</div>
              <button className="btn-primary" onClick={() => setShowChannelPicker(false)}>Done</button>
            </div>
            <div className="field">
              <input
                placeholder="Search Telegram chats, channels, bots, archived..."
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              {(['All', 'Channel', 'Forum', 'Group', 'Bot', 'Chat', 'Archived'] as const).map((f) => (
                <button
                  key={f}
                  className={`pill-btn ${pickerFilter === f ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                  onClick={() => setPickerFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>
            <div style={{ maxHeight: '55vh', overflowY: 'auto' }}>
              {filteredPickerChannels.length === 0 ? (
                <div className="empty-state" style={{ padding: 24 }}>No matching chats found.</div>
              ) : (
                filteredPickerChannels.map((ch) => {
                  const checked = settings?.monitoredChannels.includes(ch.id) || false;
                  return (
                    <div
                      key={ch.id}
                      className="sheet-action"
                      onClick={() => void toggleMonitoredChannel(ch.id)}
                    >
                      <div className={`check-circle ${checked ? 'checked' : ''}`}>{checked ? '✓' : ''}</div>
                      {ch.posterUrl ? (
                        <img
                          src={ch.posterUrl}
                          alt={ch.title}
                          loading="lazy"
                          style={{ width: 38, height: 38, borderRadius: 10, objectFit: 'cover', flexShrink: 0, background: '#14161c' }}
                        />
                      ) : (
                        <div
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 10,
                            flexShrink: 0,
                            background: 'rgba(59, 130, 246, 0.2)',
                            color: '#93c5fd',
                            display: 'grid',
                            placeItems: 'center',
                            fontWeight: 800,
                            fontSize: 15
                          }}
                        >
                          {(ch.title || '?').charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ch.title}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{ch.rating} • {ch.overview}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Diagnostic Logs Modal */}
      {showLogs && (
        <div className="modal-backdrop" onClick={() => setShowLogs(false)}>
          <div className="modal-card" style={{ width: 'min(680px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="subbar">
              <div style={{ fontWeight: 700, fontSize: 16 }}>📋 Diagnostic & Streaming Logs <span style={{ fontSize: 11, color: 'var(--success)', fontWeight: 600 }}>• LIVE</span></div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn-blue"
                  onClick={async () => {
                    const text = logs.map((l) => `[${l.timestamp}] [${l.tag}] ${l.message}`).join('\n');
                    await window.teleflix.copyText(text || 'No logs recorded yet.');
                    showToast('Logs copied to clipboard');
                  }}
                >
                  Copy
                </button>
                <button className="btn-secondary" onClick={async () => { await window.teleflix.clearLogs(); setLogs(await window.teleflix.getLogs()); }}>Clear</button>
                <button className="btn-secondary" onClick={async () => setLogs(await window.teleflix.getLogs())}>Refresh</button>
                <button className="btn-secondary" onClick={() => setShowLogs(false)}>Close</button>
              </div>
            </div>
            <div className="mono-box">
              {logs.length === 0
                ? 'No logs recorded yet.'
                : logs.map((l, idx) => (
                    <div key={idx} style={{ color: l.isError || l.tag.includes(':ERR') ? '#f87171' : undefined }}>
                      {`[${l.timestamp}] [${l.tag}] ${l.message}`}
                    </div>
                  ))}
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
