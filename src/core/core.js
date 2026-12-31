'use strict';

const DEFAULT_SETTINGS = {
  resumeBadges: true,
  historyRedirect: false,
  subsRedirect: false,
  hideShorts: false,
  hideWatchedDefault: false,
  pickupShelf: true,
  ghostModeActive: false,
  backupReminderFrequency: 'weekly',
  watchedThreshold: 95,
  countBackgroundPlayback: false,
  keepLocalNoticeCollapsed: false,
  firstTimeSetupComplete: false,
  pinnedChannels: []
};

const YOUTUBE_HOST_RE = /^(?:www\.|m\.|music\.)?youtube\.com$/i;
const YOUTUBE_SHORT_HOST_RE = /^youtu\.be$/i;
const YOUTUBE_PATH_ID_RE = /^\/(?:shorts|embed|live)\/([^/?&#]+)/i;
const YOUTUBE_CHANNEL_AVATAR_HOST_RE = /^yt3\.(?:ggpht|googleusercontent)\.com$/i;
const YOUTUBE_CANONICAL_CHANNEL_PATH_RE = /^\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)/i;
const CONTACT_EMAIL_PARTS = ['Z2VvcmdlZWxsaW90dGRldmVsb3Blcg==', 'Z21haWwuY29t'];

const getContactEmail = () => CONTACT_EMAIL_PARTS.map((part) => atob(part)).join('@');

const setupEmailReveal = ({ button, container, version = '', onCopy = null } = {}) => {
  if (!button || !container) return;

  button.addEventListener('click', () => {
    const show = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(show));
    button.textContent = show ? 'Hide email' : 'Reveal email';
    container.replaceChildren();

    if (!show) return;

    const email = getContactEmail();
    const subject = version
      ? `WatchHistory for YouTube v${version} - Bug Report`
      : 'WatchHistory for YouTube - Bug Report';

    const link = document.createElement('a');
    link.className = 'contact-email-link';
    link.href = `mailto:${email}?subject=${encodeURIComponent(subject)}`;
    link.textContent = email;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-sm contact-copy-btn';
    copyBtn.textContent = 'Copy email';
    copyBtn.addEventListener('click', () => {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(email).then(() => {
          if (typeof onCopy === 'function') onCopy();
        }).catch(() => {});
      }
    });

    container.append(link, copyBtn);
  });
};

const isSafeChannelUrl = (url) =>
  typeof url === 'string' && (url.startsWith('https://www.youtube.com/') || url.startsWith('/'));

const isSafeChannelAvatarUrl = (url) => {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' && YOUTUBE_CHANNEL_AVATAR_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
};

const normalizeChannelUrlKey = (channelUrl) => {
  if (!isSafeChannelUrl(channelUrl)) return '';
  try {
    const parsed = new URL(channelUrl, 'https://www.youtube.com');
    if (!YOUTUBE_HOST_RE.test(parsed.hostname)) return '';
    const match = parsed.pathname.match(YOUTUBE_CANONICAL_CHANNEL_PATH_RE);
    return match ? `url:${decodeURIComponent(match[1]).toLowerCase()}` : '';
  } catch {
    return '';
  }
};

const normalizeChannelNameKey = (channel) => {
  const cleaned = String(channel || '').trim().toLowerCase();
  return cleaned ? `name:${cleaned}` : '';
};

const isChannelPinned = (entry, pinnedChannels) => {
  if (!entry || !Array.isArray(pinnedChannels) || pinnedChannels.length === 0) return false;
  const pinnedSet = new Set(pinnedChannels);
  return pinnedSet.has(entry.key)
    || (entry.urlKey ? pinnedSet.has(entry.urlKey) : false)
    || (entry.nameKey ? pinnedSet.has(entry.nameKey) : false);
};

const aggregateChannels = (videos = [], watchSessions = []) => {
  const sessionSecondsByVideo = new Map();
  if (Array.isArray(watchSessions)) {
    for (const session of watchSessions) {
      if (!session || !session.videoId || !Number.isFinite(session.seconds) || session.seconds <= 0) continue;
      sessionSecondsByVideo.set(
        session.videoId,
        (sessionSecondsByVideo.get(session.videoId) || 0) + session.seconds
      );
    }
  }

  // Process newest-first so display name, channelUrl, avatar, and latestVideoId prefer the most recent record.
  const orderedVideos = [...(Array.isArray(videos) ? videos : [])]
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

  const entries = [];
  const byUrlKey = new Map();
  const byNameKey = new Map();

  for (const video of orderedVideos) {
    const rawChannel = typeof video?.channel === 'string' ? video.channel.trim() : '';
    if (!rawChannel) continue;

    const nameKey = normalizeChannelNameKey(rawChannel);
    const urlKey = normalizeChannelUrlKey(video.channelUrl || '');
    const avatar = isSafeChannelAvatarUrl(video.channelAvatar || '') ? video.channelAvatar.trim() : '';
    const safeUrl = isSafeChannelUrl(video.channelUrl || '') ? video.channelUrl : '';

    let entry = (urlKey && byUrlKey.get(urlKey)) || byNameKey.get(nameKey);
    if (!entry) {
      entry = {
        key: urlKey || nameKey,
        urlKey,
        nameKey,
        channel: rawChannel,
        channelUrl: safeUrl,
        channelAvatar: avatar,
        videoCount: 0,
        totalWatches: 0,
        completedCount: 0,
        watchSeconds: 0,
        lastWatchedAt: 0,
        latestVideoId: ''
      };
      entries.push(entry);
    } else {
      if (!entry.urlKey && urlKey) {
        entry.urlKey = urlKey;
        entry.key = urlKey;
      }
      if (!entry.channelUrl && safeUrl) entry.channelUrl = safeUrl;
      if (!entry.channelAvatar && avatar) entry.channelAvatar = avatar;
    }

    if (entry.urlKey) byUrlKey.set(entry.urlKey, entry);
    if (nameKey) byNameKey.set(nameKey, entry);

    entry.videoCount += 1;
    entry.totalWatches += getWatchCount(video);
    if (video.watched === true) entry.completedCount += 1;

    const recordedSeconds = sessionSecondsByVideo.get(video.videoId);
    entry.watchSeconds += recordedSeconds != null ? recordedSeconds : getLegacyWatchSeconds(video);

    const ts = typeof video.timestamp === 'number' ? video.timestamp : 0;
    if (!entry.latestVideoId && video.videoId) {
      entry.latestVideoId = video.videoId;
      entry.lastWatchedAt = ts;
    } else if (ts > entry.lastWatchedAt) {
      entry.lastWatchedAt = ts;
      if (video.videoId) entry.latestVideoId = video.videoId;
    }
  }

  return entries;
};

const sortChannels = (channels, sortBy = 'videos') => {
  const list = [...channels];
  if (sortBy === 'watches') {
    list.sort((a, b) => b.totalWatches - a.totalWatches
      || b.videoCount - a.videoCount
      || b.lastWatchedAt - a.lastWatchedAt
      || a.channel.localeCompare(b.channel));
  } else if (sortBy === 'time') {
    list.sort((a, b) => b.watchSeconds - a.watchSeconds
      || b.videoCount - a.videoCount
      || b.lastWatchedAt - a.lastWatchedAt
      || a.channel.localeCompare(b.channel));
  } else if (sortBy === 'recent') {
    list.sort((a, b) => b.lastWatchedAt - a.lastWatchedAt
      || b.videoCount - a.videoCount
      || a.channel.localeCompare(b.channel));
  } else if (sortBy === 'name') {
    list.sort((a, b) => a.channel.localeCompare(b.channel)
      || b.videoCount - a.videoCount);
  } else {
    list.sort((a, b) => b.videoCount - a.videoCount
      || b.totalWatches - a.totalWatches
      || b.lastWatchedAt - a.lastWatchedAt
      || a.channel.localeCompare(b.channel));
  }
  return list;
};

const getWatchCount = (video) =>
  typeof video.watchCount === 'number' ? video.watchCount : (video.watched ? 1 : 0);

// Legacy records may only have an estimated total derived from position and
// completions. Keep a snapshot when that position is manually reset.
const getLegacyWatchSeconds = (video) => {
  const time = typeof video.time === 'number' ? Math.max(0, video.time) : 0;
  const duration = typeof video.duration === 'number' ? Math.max(0, video.duration) : 0;
  const count = Math.max(0, getWatchCount(video));
  if (Number.isFinite(video.legacyWatchSeconds)) {
    const baselineCount = Number.isFinite(video.legacyWatchCount) ? video.legacyWatchCount : count;
    const offset = Number.isFinite(video.legacyTimeOffset) ? Math.max(0, video.legacyTimeOffset) : 0;
    return Math.max(0, video.legacyWatchSeconds) + Math.max(0, count - baselineCount - 1) * duration + Math.max(0, time - offset);
  }
  const playbackCount = Math.max(0, count - (video.manualCompletion ? 1 : 0));
  return Math.max(0, playbackCount - 1) * duration + time;
};

const getVideoProgress = (video) =>
  video.duration > 0 ? video.time / video.duration : 0;

const getVideoUrl = (video) => {
  const videoId = encodeURIComponent(video.videoId);
  return video.live || video.watched
    ? `https://www.youtube.com/watch?v=${videoId}`
    : `https://www.youtube.com/watch?v=${videoId}&t=${video.time || 0}s`;
};

const getVideoThumbnailUrl = (videoId) =>
  `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;

const extractYoutubeVideoId = (raw) => {
  const input = String(raw || '').trim();
  if (!input) return '';

  let url;
  try {
    url = new URL(input.includes('://') ? input : `https://${input}`);
  } catch {
    return '';
  }

  const host = url.hostname;
  if (YOUTUBE_SHORT_HOST_RE.test(host)) {
    const id = url.pathname.split('/').filter(Boolean)[0] || '';
    return id.split(/[?&#]/)[0];
  }

  if (!YOUTUBE_HOST_RE.test(host)) return '';

  const fromQuery = url.searchParams.get('v');
  if (fromQuery) return fromQuery;

  const pathMatch = url.pathname.match(YOUTUBE_PATH_ID_RE);
  return pathMatch ? pathMatch[1] : '';
};

const matchesHistorySearchByVideoId = (video, query, extractedId = '') => {
  const normalizedQuery = String(query || '').toLowerCase().trim();
  const videoId = String(video.videoId || '').toLowerCase();
  if (normalizedQuery && videoId.includes(normalizedQuery)) return true;

  const id = String(extractedId || '').toLowerCase();
  return Boolean(id) && videoId === id;
};

const formatDuration = (seconds) => {
  const totalSeconds = Math.max(0, Math.round(seconds || 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
};

// An unseen video's timestamp records when it was added manually; it does not
// represent a viewing. Existing records retain their actual last-viewed date.
const toggleWatchedState = (existing, watchedThreshold, fallbackVideo, timestamp = Date.now(), action = 'toggle') => {
  const wasWatched = existing?.watched === true;
  const video = existing ? { ...existing } : {
    videoId: fallbackVideo?.videoId || '',
    title: fallbackVideo?.title || '',
    channel: fallbackVideo?.channel || '',
    channelUrl: fallbackVideo?.channelUrl || '',
    ...(fallbackVideo?.channelAvatar ? { channelAvatar: fallbackVideo.channelAvatar } : {}),
    time: fallbackVideo?.time || 0,
    duration: fallbackVideo?.duration || 0,
    manualOnly: true,
    timestamp
  };
  const watchCount = typeof video.watchCount === 'number'
    ? video.watchCount
    : (wasWatched ? 1 : 0);

  video.watched = action === 'mark' || (action === 'toggle' && !wasWatched);
  const creditedWatch = video.watched && !wasWatched && watchCount === 0;
  video.watchCount = watchCount + (creditedWatch ? 1 : 0);
  if (creditedWatch) {
    video.manualCompletion = true;
    video.manualCompletedAt = timestamp;
    // A reset may already have captured a legacy estimate before this credit.
    if (Number.isFinite(video.legacyWatchSeconds)) {
      video.legacyWatchCount = (Number.isFinite(video.legacyWatchCount) ? video.legacyWatchCount : 0) + 1;
    }
  }
  if (!video.watched) video.time = 0;

  return { video, creditedWatch };
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DEFAULT_SETTINGS,
    aggregateChannels,
    extractYoutubeVideoId,
    formatDuration,
    getContactEmail,
    getLegacyWatchSeconds,
    getVideoProgress,
    getVideoThumbnailUrl,
    getVideoUrl,
    getWatchCount,
    isChannelPinned,
    isSafeChannelAvatarUrl,
    isSafeChannelUrl,
    matchesHistorySearchByVideoId,
    normalizeChannelNameKey,
    normalizeChannelUrlKey,
    setupEmailReveal,
    sortChannels,
    toggleWatchedState
  };
}