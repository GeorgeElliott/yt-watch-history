/**
 * WatchHistory for YouTube™ - Content Script
 */

const DEBUG = false;
const log = (...args) => { if (DEBUG) console.log('[WatchHistory for YouTube]', ...args); };

let rewatchingVideoId = null;
let completedVideoId = null;
let completedVideoTime = 0;
let resumeAppliedVideoId = null;
let resumePendingVideoId = null;
let liveTrackingVideoId = null;
let liveLastSampleAt = 0;
let watchTrackingVideoId = null;
let watchTrackingState = null;
let watchLastSampleAt = 0;
let watchLastCurrentTime = 0;
let watchAccumulatedSeconds = 0;
let countBackgroundPlayback = false;
let cachedWatchedThreshold = 95;
// Until the initial setting is loaded, do not record automatic activity.
let ghostModeActive = true;
let recordingGeneration = 0;
let ghostExitBaseline = null;
const resetRecordingTracking = () => {
  watchTrackingVideoId = null;
  watchTrackingState = null;
  watchLastSampleAt = 0;
  watchLastCurrentTime = 0;
  watchAccumulatedSeconds = 0;
  liveTrackingVideoId = null;
  liveLastSampleAt = 0;
  completedVideoId = null;
  completedVideoTime = 0;
  rewatchingVideoId = null;
};

const isWatchPage = () => location.pathname === '/watch';

// YouTube reuses the content video element for in-stream adverts.
const isAdPlaying = () => Boolean(document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting'));

const suspendAdTracking = () => {
  if (!isAdPlaying()) return false;
  // Keep time already watched, but never sample the advert's media clock.
  flushActiveWatchTime(null, watchTrackingVideoId, watchTrackingState);
  liveTrackingVideoId = null;
  liveLastSampleAt = 0;
  return true;
};

const EXCLUDED_VIDEO_ANCESTOR_SELECTOR = [
  '[hidden]',
  'ytd-browse',
  'ytd-video-preview',
  '#inline-preview-player',
  'ytd-miniplayer'
].join(', ');

const getWatchVideo = () => {
  if (typeof document.querySelectorAll !== 'function') {
    return document.querySelector('video');
  }
  const watchPlayerSelectors = [
    'ytd-watch-flexy #movie_player video.html5-main-video',
    'ytd-watch-grid #movie_player video.html5-main-video',
    '#movie_player video.html5-main-video',
    '#movie_player video'
  ];
  for (const selector of watchPlayerSelectors) {
    const candidates = document.querySelectorAll(selector);
    for (const candidate of candidates) {
      if (!candidate.closest || !candidate.closest(EXCLUDED_VIDEO_ANCESTOR_SELECTOR)) {
        return candidate;
      }
    }
  }
  const videos = document.querySelectorAll('video');
  for (const candidate of videos) {
    if (!candidate.closest || !candidate.closest(EXCLUDED_VIDEO_ANCESTOR_SELECTOR)) {
      return candidate;
    }
  }
  return null;
};

const isWatchRootStale = (videoId) => {
  if (!videoId || typeof document.querySelectorAll !== 'function') return false;
  const watchRoots = [...document.querySelectorAll('ytd-watch-flexy, ytd-watch-grid')]
    .filter((root) => !root.closest || !root.closest('[hidden]'));
  if (!watchRoots.length) return false;
  return !watchRoots.some((root) => root.getAttribute('video-id') === videoId || !root.hasAttribute('video-id'));
};

const sanitizeWatchTitle = (rawTitle) => {
  const cleaned = String(rawTitle || '')
    .replace(/^\(\d+\)\s+/, '')
    .replace(/\s*-\s*YouTube$/, '')
    .trim();
  return cleaned === 'YouTube' ? '' : cleaned;
};

const getWatchTitle = (videoId = new URLSearchParams(window.location.search).get('v') || '') => {
  if (typeof document.querySelectorAll === 'function' && !isWatchRootStale(videoId)) {
    const watchRoots = [...document.querySelectorAll('ytd-watch-flexy, ytd-watch-grid')]
      .filter((root) => !root.closest || !root.closest('[hidden]'));
    const activeRoot = watchRoots.find((root) => !videoId || root.getAttribute('video-id') === videoId)
      || watchRoots.find((root) => !root.hasAttribute('video-id'));
    const titleRoot = activeRoot || document;
    const titleSelectors = [
      'ytd-watch-metadata h1 yt-formatted-string',
      'ytd-watch-metadata #title h1',
      'ytd-video-primary-info-renderer h1.title yt-formatted-string'
    ];
    for (const selector of titleSelectors) {
      const elements = titleRoot.querySelectorAll(selector);
      for (const element of elements) {
        if (element.closest && element.closest('[hidden], ytd-browse, ytd-playlist-panel-renderer, ytd-miniplayer')) continue;
        const text = (element.textContent || '').trim();
        if (text) return text;
      }
    }
  }

  if (videoId && typeof getPlayerResponse === 'function') {
    const response = getPlayerResponse();
    if (response?.videoDetails?.videoId === videoId) {
      const playerTitle = String(response.videoDetails.title || '').trim();
      if (playerTitle) return playerTitle;
    }
  }

  if (isWatchRootStale(videoId)) return '';
  return sanitizeWatchTitle(document.title);
};

const extractJsonObject = (source, startIndex) => {
  if (startIndex < 0 || source[startIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(startIndex, i + 1);
    }
  }
  return null;
};

const getPlayerResponse = () => {
  const marker = 'ytInitialPlayerResponse = ';
  const scripts = document.querySelectorAll('script');
  let latestResponse = null;
  for (const script of scripts) {
    const source = script.textContent || '';
    const markerIndex = source.indexOf(marker);
    if (markerIndex < 0) continue;

    const jsonStart = source.indexOf('{', markerIndex + marker.length);
    const jsonText = extractJsonObject(source, jsonStart);
    if (!jsonText) continue;

    try {
      latestResponse = JSON.parse(jsonText);
    } catch {
      // YouTube may replace the inline response while navigating in-place.
    }
  }
  return latestResponse;
};

const getVideoStreamState = (videoId = new URLSearchParams(window.location.search).get('v') || '') => {
  const response = getPlayerResponse();
  const videoDetails = response?.videoDetails;
  const responseMatches = !videoId || !videoDetails?.videoId || videoDetails.videoId === videoId;
  if (responseMatches) {
    const broadcastDetails = response?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;
    const isLiveContent = videoDetails?.isLiveContent === true || Boolean(broadcastDetails);
    const isCurrentlyLive = broadcastDetails?.isLiveNow === true;

    if (isCurrentlyLive) return 'live';
    if (isLiveContent) return 'liveReplay';
  }

  // Fallback for SPA navigations where ytInitialPlayerResponse belongs to an earlier page.
  const player = document.getElementById('movie_player') || document;
  const badge = player.querySelector('.ytp-live-badge');
  const hasLiveBadge = badge != null
    && (!badge.closest || !badge.closest('[hidden]'))
    && (typeof getComputedStyle !== 'function' || getComputedStyle(badge).display !== 'none');
  if (hasLiveBadge) return 'live';
  return 'normal';
};

const isLiveStream = () => getVideoStreamState() === 'live';

//  Resume & Save (watch pages only) 

const hasExplicitTimestamp = () => {
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get('t') || params.get('start') || '').trim();
  if (!raw) return false;
  const match = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i);
  if (!match) return false;
  const seconds = (parseInt(match[1] || '0', 10) * 3600)
    + (parseInt(match[2] || '0', 10) * 60)
    + parseInt(match[3] || '0', 10);
  return seconds > 0;
};

const resumeVideo = () => {
  if (!isWatchPage() || isAdPlaying()) return;

  const video   = getWatchVideo();
  const videoId = new URLSearchParams(window.location.search).get('v');

  if (!video || !videoId) return;
  if (isWatchRootStale(videoId)) return;
  if (typeof video.readyState === 'number' && video.readyState < 1) return;
  if (resumeAppliedVideoId === videoId || resumePendingVideoId === videoId) return;

  resumePendingVideoId = videoId;
  const generation = recordingGeneration;

  // If this is a livestream, jump to the live edge immediately.
  if (isLiveStream()) {
    if (Number.isFinite(video.duration)) video.currentTime = video.duration;
    resumePendingVideoId = null;
    resumeAppliedVideoId = videoId;
    log('Livestream detected — jumped to live');
    return;
  }

  const explicitTimestamp = hasExplicitTimestamp();

  // Ask the background service worker to look up the saved position
  // in IndexedDB. Content scripts cannot access extension IDB directly.
  chrome.runtime.sendMessage({ type: 'idb-get-video', videoId }, (response) => {
    if (resumePendingVideoId === videoId) resumePendingVideoId = null;
    if (isAdPlaying()) return;
    if (generation !== recordingGeneration || new URLSearchParams(window.location.search).get('v') !== videoId) return;
    if (isWatchRootStale(videoId)) return;
    if (typeof video.readyState === 'number' && video.readyState < 1) return;

    const savedVideo = response && response.video;
    // Only auto-jump if the user hasn't already seeked past the start or opened an explicit &t= link.
    if (savedVideo) {
      if (!ghostModeActive && savedVideo.watched && !explicitTimestamp && video.currentTime < 5) {
        rewatchingVideoId = videoId;
      }
      if (!explicitTimestamp && video.currentTime < 5) {
        const startTime = savedVideo.watched ? 0 : savedVideo.time;
        video.currentTime = startTime;
        log(`Resumed at ${startTime}s`);
      }
    }
    resumeAppliedVideoId = videoId;
  });
};

const YOUTUBE_CHANNEL_PATH_RE = /^\/(?:@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)/i;

const EXCLUDED_CHANNEL_ANCESTOR_SELECTOR = [
  '[hidden]',
  'ytd-browse',
  'ytd-playlist-panel-renderer',
  'ytd-playlist-header-renderer',
  'ytd-playlist-sidebar-renderer',
  'ytd-miniplayer',
  'ytd-guide-renderer',
  'ytd-ad-slot-renderer',
  '#player-ads',
  '#comments',
  '#related',
  '#ytwh-pickup-shelf'
].join(', ');

const WATCH_OWNER_CONTAINER_SELECTORS = [
  'ytd-watch-metadata #owner ytd-video-owner-renderer',
  'ytd-watch-metadata #owner',
  'ytd-watch-metadata ytd-video-owner-renderer',
  'ytd-watch-metadata #upload-info',
  'ytd-video-secondary-info-renderer ytd-video-owner-renderer',
  'ytd-video-secondary-info-renderer #top-row'
];

const WATCH_OWNER_LINK_SELECTORS = [
  'ytd-channel-name#channel-name a, ytd-channel-name a, #channel-name a, #upload-info ytd-channel-name a',
  'a[href*="/@"], a[href*="/channel/"], a[href*="/c/"], a[href*="/user/"]'
];

const WATCH_OWNER_TEXT_SELECTORS = [
  'ytd-channel-name #text-container a',
  'ytd-channel-name #text',
  'ytd-channel-name yt-formatted-string',
  '#channel-name #text',
  'ytd-channel-name'
];

const CHANNEL_AVATAR_SELECTORS = [
  '#avatar img',
  'yt-avatar-shape img',
  'yt-decorated-avatar-view-model img',
  'yt-img-shadow img',
  'img[src*="yt3.ggpht.com"]',
  'img[src*="yt3.googleusercontent.com"]'
];

const normalizeChannelAvatarUrl = (src) => {
  const raw = typeof src === 'string' ? src.trim() : '';
  if (!raw) return '';
  try {
    const url = new URL(raw, 'https://yt3.ggpht.com');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const normalized = `https://${url.host}${url.pathname}${url.search}`;
    return isSafeChannelAvatarUrl(normalized) ? normalized : '';
  } catch {
    return '';
  }
};

const extractAvatarFromContainer = (container, requireValidOwner = false) => {
  if (!container) return '';
  for (const selector of CHANNEL_AVATAR_SELECTORS) {
    const images = container.querySelectorAll(selector);
    for (const img of images) {
      if (img.closest('[hidden]')) continue;
      if (requireValidOwner && !isValidWatchOwnerElement(img)) continue;
      const src = normalizeChannelAvatarUrl(img.getAttribute('src') || img.currentSrc || '');
      if (src) return src;
    }
  }
  return '';
};

const normalizeChannelUrl = (href) => {
  const raw = typeof href === 'string' ? href.trim() : '';
  if (!raw) return '';
  try {
    const url = new URL(raw, 'https://www.youtube.com');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!YOUTUBE_HOST_RE.test(url.hostname)) return '';
    if (!YOUTUBE_CHANNEL_PATH_RE.test(url.pathname)) return '';
    return `https://www.youtube.com${url.pathname}`;
  } catch {
    return '';
  }
};

const getCleanElementText = (element) => {
  if (!element) return '';
  // Avoid concatenating nested Polymer tooltip or verification-badge text inside ytd-channel-name.
  if (typeof element.matches === 'function' && element.matches('ytd-channel-name')) {
    const inner = element.querySelector('#text-container, #text, yt-formatted-string');
    if (inner) {
      const innerText = (inner.textContent || '').trim();
      if (innerText) return innerText;
    }
    if (typeof element.cloneNode === 'function') {
      const clone = element.cloneNode(true);
      clone.querySelectorAll('tp-yt-paper-tooltip, ytd-badge-supported-renderer').forEach((node) => node.remove());
      const stripped = (clone.textContent || '').trim();
      if (stripped) return stripped;
    }
  }
  return (element.textContent || '').trim()
    || (element.getAttribute('title') || '').trim()
    || (element.getAttribute('aria-label') || '').trim();
};

const isValidWatchOwnerElement = (element) =>
  Boolean(element) && !element.closest(EXCLUDED_CHANNEL_ANCESTOR_SELECTOR);

const extractChannelFromContainer = (container, linkSelectors, textSelectors, requireValidOwner = false) => {
  if (!container) return null;
  let fallbackUrl = '';
  const channelAvatar = extractAvatarFromContainer(container, requireValidOwner);

  for (const selector of linkSelectors) {
    const links = container.querySelectorAll(selector);
    for (const link of links) {
      if (link.closest('[hidden]')) continue;
      if (requireValidOwner && !isValidWatchOwnerElement(link)) continue;

      const url = normalizeChannelUrl(link.getAttribute('href') || '');
      if (url && !fallbackUrl) fallbackUrl = url;

      const text = getCleanElementText(link);
      if (text && text.length < 200) {
        return { channel: text, channelUrl: url || fallbackUrl, channelAvatar };
      }
    }
  }

  for (const selector of textSelectors) {
    const elements = container.querySelectorAll(selector);
    for (const element of elements) {
      if (element.closest('[hidden]')) continue;
      if (requireValidOwner && !isValidWatchOwnerElement(element)) continue;

      const text = getCleanElementText(element);
      if (text && text.length < 200) {
        return { channel: text, channelUrl: fallbackUrl, channelAvatar };
      }
    }
  }

  return null;
};

const getChannelFromWatchRoot = (videoId) => {
  const watchRoots = [...document.querySelectorAll('ytd-watch-flexy, ytd-watch-grid')]
    .filter((root) => !root.closest('[hidden]'));
  if (!watchRoots.length) return null;

  let activeRoot = watchRoots[0];
  if (videoId) {
    const matchingRoot = watchRoots.find((root) => root.getAttribute('video-id') === videoId);
    const untaggedRoot = watchRoots.find((root) => !root.hasAttribute('video-id'));
    activeRoot = matchingRoot || untaggedRoot || null;
    // Watch page DOM still reflects the previous video during an SPA transition.
    if (!activeRoot) return { channel: '', channelUrl: '', stale: true };
  }

  for (const selector of WATCH_OWNER_CONTAINER_SELECTORS) {
    const containers = activeRoot.querySelectorAll(selector);
    for (const container of containers) {
      if (!isValidWatchOwnerElement(container)) continue;
      const extracted = extractChannelFromContainer(
        container,
        WATCH_OWNER_LINK_SELECTORS,
        WATCH_OWNER_TEXT_SELECTORS,
        true
      );
      if (extracted?.channel) return extracted;
    }
  }

  return { channel: '', channelUrl: '' };
};

const getChannelFromPlayerResponse = (videoId) => {
  if (!videoId) return null;
  const response = getPlayerResponse();
  const videoDetails = response?.videoDetails;
  if (!videoDetails || videoDetails.videoId !== videoId) return null;

  const microformat = response?.microformat?.playerMicroformatRenderer;
  const channel = String(videoDetails.author || microformat?.ownerChannelName || '').trim();
  if (!channel) return null;

  const profileUrl = normalizeChannelUrl(microformat?.ownerProfileUrl || '');
  const channelId = typeof videoDetails.channelId === 'string' ? videoDetails.channelId.trim() : '';
  const channelUrl = profileUrl || (channelId ? `https://www.youtube.com/channel/${encodeURIComponent(channelId)}` : '');
  return { channel, channelUrl };
};

const getChannelFromMicrodata = (videoId) => {
  if (!videoId) return null;

  const videoObjects = document.querySelectorAll('[itemscope][itemtype*="VideoObject"]');
  for (const container of videoObjects) {
    if (!isValidWatchOwnerElement(container)) continue;
    const idMeta = container.querySelector('meta[itemprop="identifier"], meta[itemprop="videoId"]');
    if (!idMeta || (idMeta.getAttribute('content') || '').trim() !== videoId) continue;

    const nameEl = container.querySelector('[itemprop="author"] [itemprop="name"]');
    const channel = (nameEl?.getAttribute('content') || nameEl?.textContent || '').trim();
    if (!channel) continue;

    const urlEl = container.querySelector('[itemprop="author"] [itemprop="url"]');
    const rawUrl = urlEl?.getAttribute('href') || urlEl?.getAttribute('content') || '';
    const channelId = (container.querySelector('meta[itemprop="channelId"]')?.getAttribute('content') || '').trim();
    const channelUrl = normalizeChannelUrl(rawUrl)
      || (channelId ? `https://www.youtube.com/channel/${encodeURIComponent(channelId)}` : '');
    return { channel, channelUrl };
  }

  const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
  for (const script of jsonLdScripts) {
    try {
      const parsed = JSON.parse(script.textContent || '');
      const entries = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [parsed]);

      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const type = entry['@type'];
        const isVideoObject = type === 'VideoObject'
          || (Array.isArray(type) && type.includes('VideoObject'));
        if (!isVideoObject) continue;

        const matchesVideoId = entry.identifier === videoId
          || extractYoutubeVideoId(entry.embedUrl || '') === videoId
          || extractYoutubeVideoId(entry.url || '') === videoId
          || extractYoutubeVideoId(entry['@id'] || '') === videoId;
        if (!matchesVideoId) continue;

        const author = Array.isArray(entry.author) ? entry.author[0] : entry.author;
        const channel = String(author?.name || '').trim();
        if (!channel) continue;

        const channelUrl = normalizeChannelUrl(author?.url || '');
        return { channel, channelUrl };
      }
    } catch { /* ignore malformed JSON-LD */ }
  }

  return null;
};

const getWatchChannelInfo = (videoId = new URLSearchParams(window.location.search).get('v') || '') => {
  const fromWatchRoot = getChannelFromWatchRoot(videoId);
  if (fromWatchRoot?.channel) return fromWatchRoot;

  const fromPlayer = getChannelFromPlayerResponse(videoId);
  if (fromPlayer?.channel) return fromPlayer;

  const fromMicrodata = getChannelFromMicrodata(videoId);
  if (fromMicrodata?.channel) return fromMicrodata;

  // Standalone fallback when no watch root wrapper exists (e.g. minimal DOM).
  if (!fromWatchRoot && !document.querySelector('ytd-watch-flexy, ytd-watch-grid')) {
    for (const selector of [...WATCH_OWNER_CONTAINER_SELECTORS, 'ytd-video-owner-renderer']) {
      const containers = document.querySelectorAll(selector);
      for (const container of containers) {
        if (!isValidWatchOwnerElement(container)) continue;
        const extracted = extractChannelFromContainer(
          container,
          WATCH_OWNER_LINK_SELECTORS,
          WATCH_OWNER_TEXT_SELECTORS,
          true
        );
        if (extracted?.channel) return extracted;
      }
    }
  }

  return { channel: '', channelUrl: '', channelAvatar: '' };
};

const getChannelName = (videoId) => getWatchChannelInfo(videoId).channel;

const getChannelUrl = (videoId) => getWatchChannelInfo(videoId).channelUrl;

const getChannelAvatar = (videoId) => getWatchChannelInfo(videoId).channelAvatar || '';

const _doSaveProgressInternal = (watchedThreshold = cachedWatchedThreshold, generation = recordingGeneration, sampleAt = Date.now()) => {
  if (ghostModeActive || generation !== recordingGeneration || suspendAdTracking()) return;
  const video = getWatchVideo();
  const videoId = new URLSearchParams(window.location.search).get('v');
  if (!video || !videoId) return;
  if (isWatchRootStale(videoId)) return;
  if (typeof video.readyState === 'number' && video.readyState < 1) return;
  if (ghostExitBaseline?.videoId === videoId && !ghostExitBaseline.observedPlayback) return;

  const streamState = getVideoStreamState(videoId);
  const isLive = streamState === 'live';
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  const progress = duration > 0 ? currentTime / duration : 0;
  const suppressCompletion = ghostExitBaseline?.videoId === videoId &&
    ghostExitBaseline.progress >= watchedThreshold / 100;
  let liveWatchDelta = 0;
  if (isLive) {
    if (liveTrackingVideoId === videoId && liveLastSampleAt > 0) {
      liveWatchDelta = Math.min(30, Math.max(0, sampleAt - liveLastSampleAt) / 1000);
    }
    liveTrackingVideoId = videoId;
    liveLastSampleAt = sampleAt;
  } else if (liveTrackingVideoId !== videoId) {
    liveTrackingVideoId = null;
    liveLastSampleAt = 0;
  }

  const rewatch = rewatchingVideoId === videoId;
  const sample = {
    videoId,
    title: getWatchTitle(videoId),
    channel: getChannelName(),
    channelUrl: getChannelUrl(),
    channelAvatar: typeof getChannelAvatar === 'function' ? getChannelAvatar() : '',
    currentTime: Math.floor(currentTime),
    duration: Math.floor(duration),
    progress,
    streamState,
    watchedThreshold,
    sampleAt,
    liveWatchDelta,
    rewatch,
    suppressCompletion: Boolean(suppressCompletion),
    ghostExit: ghostExitBaseline?.videoId === videoId
      ? { token: ghostExitBaseline.token, time: ghostExitBaseline.time } : null
  };
  // The threshold and ended event belong to the same completed viewing.
  if (!isLive && duration > 0 && progress >= watchedThreshold / 100 && !suppressCompletion) {
    rewatchingVideoId = null;
    completedVideoId = videoId;
    completedVideoTime = currentTime;
  }
  chrome.runtime.sendMessage({ type: 'idb-record-playback', sample }, (result) => {
    if (result?.video) invalidateHistoryCache();
  });
};

const _doSaveProgress = () => {
  if (ghostModeActive || suspendAdTracking()) return;
  const generation = recordingGeneration;
  const requestedAt = Date.now();
  const requestedVideoId = new URLSearchParams(window.location.search).get('v');
  const requestedSource = getWatchVideo()?.currentSrc;
  chrome.storage.local.get({ ghostModeActive: false, watchedThreshold: cachedWatchedThreshold }, (data) => {
    if (typeof data.watchedThreshold === 'number') cachedWatchedThreshold = data.watchedThreshold;
    if (data.ghostModeActive || ghostModeActive || generation !== recordingGeneration) return;
    if (new URLSearchParams(window.location.search).get('v') !== requestedVideoId ||
        getWatchVideo()?.currentSrc !== requestedSource) return;
    _doSaveProgressInternal(data.watchedThreshold, generation, requestedAt);
  });
};

const saveProgressSync = () => {
  if (!isWatchPage() || ghostModeActive || suspendAdTracking()) return;
  _doSaveProgressInternal(cachedWatchedThreshold, recordingGeneration, Date.now());
};

const recordActiveWatchTime = (video, videoId, streamState) => {
  if (ghostModeActive || suspendAdTracking()) return;
  const now = Date.now();
  const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;

  if (watchTrackingVideoId !== videoId || watchTrackingState !== streamState || watchLastSampleAt === 0) {
    watchTrackingVideoId = videoId;
    watchTrackingState = streamState;
    watchLastSampleAt = now;
    watchLastCurrentTime = currentTime;
    watchAccumulatedSeconds = 0;
    return;
  }

  const elapsedSeconds = Math.min(30, Math.max(0, now - watchLastSampleAt) / 1000);
  const playbackSeconds = Math.max(0, currentTime - watchLastCurrentTime);
  const watchedSeconds = streamState === 'live'
    ? elapsedSeconds
    : Math.min(elapsedSeconds, playbackSeconds);

  if (watchedSeconds > 0 && ghostExitBaseline?.videoId === videoId) {
    ghostExitBaseline.observedPlayback = true;
  }
  watchAccumulatedSeconds += watchedSeconds;
  watchLastSampleAt = now;
  watchLastCurrentTime = currentTime;

  if (watchAccumulatedSeconds < WATCH_SESSION_SECONDS) return;

  const sessionSeconds = Math.floor(watchAccumulatedSeconds / WATCH_SESSION_SECONDS) * WATCH_SESSION_SECONDS;
  watchAccumulatedSeconds -= sessionSeconds;
  chrome.runtime.sendMessage({
    type: 'idb-record-watch-session',
    ghostExit: ghostExitBaseline?.videoId === videoId ? { token: ghostExitBaseline.token, time: ghostExitBaseline.time } : null,
    watchSession: {
      videoId,
      watchedAt: now,
      seconds: sessionSeconds,
      streamType: streamState
    }
  });
};

const flushActiveWatchTime = (video, videoId, streamState, resetTracking = true) => {
  if (ghostModeActive) {
    resetRecordingTracking();
    return;
  }
  if (video && videoId && streamState && !isAdPlaying()) {
    recordActiveWatchTime(video, videoId, streamState);
  }

  const sessionSeconds = Math.round(watchAccumulatedSeconds);
  if (videoId && streamState && sessionSeconds > 0) {
    chrome.runtime.sendMessage({
      type: 'idb-record-watch-session',
      ghostExit: ghostExitBaseline?.videoId === videoId ? { token: ghostExitBaseline.token, time: ghostExitBaseline.time } : null,
      watchSession: {
        videoId,
        watchedAt: Date.now(),
        seconds: sessionSeconds,
        streamType: streamState
      }
    });
  }

  watchAccumulatedSeconds = 0;
  if (resetTracking) {
    watchTrackingVideoId = null;
    watchTrackingState = null;
    watchLastSampleAt = 0;
    watchLastCurrentTime = 0;
  }
};

const saveProgress = () => {
  if (!isWatchPage() || ghostModeActive || suspendAdTracking()) return;
  attachVideoLifecycleListeners();
  const video = getWatchVideo();
  if (!video || video.paused || (document.hidden && !countBackgroundPlayback)) return;
  const videoId = new URLSearchParams(window.location.search).get('v');
  if (isWatchRootStale(videoId)) return;
  const streamState = getVideoStreamState(videoId);
  if (videoId) recordActiveWatchTime(video, videoId, streamState);
  _doSaveProgress();
};

const saveProgressImmediate = () => {
  if (!isWatchPage()) return;
  _doSaveProgress();
};

//  Adaptive Save Interval & "ended" Handling 
// The default 10s polling interval can completely miss very short
// videos (a Short/clip that's only a few seconds long can start and
// finish between two ticks), so those never get saved/marked watched.
// We (1) switch to a much faster interval while the current video's
// known duration is short, and (2) always save immediately the moment
// a video finishes playing, rather than waiting for the next tick.

const SHORT_VIDEO_SECONDS      = 20;
const NORMAL_SAVE_INTERVAL_MS  = 10000;
const FAST_SAVE_INTERVAL_MS    = 1000;
const WATCH_SESSION_SECONDS    = 60;

let saveProgressTimer = null;

const adjustSaveProgressRate = () => {
  const video = getWatchVideo();
  const useFastInterval = !!(video && video.duration > 0 && video.duration < SHORT_VIDEO_SECONDS);

  clearInterval(saveProgressTimer);
  saveProgressTimer = setInterval(saveProgress, useFastInterval ? FAST_SAVE_INTERVAL_MS : NORMAL_SAVE_INTERVAL_MS);
};

// Attaches one-time listeners to the current <video> element so we can
// react to its actual duration/completion instead of only polling.
// Guarded with a dataset flag since YouTube frequently reuses the same
// <video> element across SPA navigations (swapping its src instead of
// recreating the element).
const attachVideoLifecycleListeners = () => {
  if (!isWatchPage()) return;
  const video = getWatchVideo();
  if (!video || video.dataset.ytwhTracked) return;
  video.dataset.ytwhTracked = '1';

  const detectReplay = () => {
    if (!isWatchPage() || ghostModeActive || suspendAdTracking()) return;
    const videoId = new URLSearchParams(window.location.search).get('v');
    // A tail replay or pause/resume must not credit another full viewing.
    // timeupdate also covers YouTube's loop mode, which may omit ended/play.
    if (videoId && completedVideoId === videoId && video.duration > 0 &&
        video.currentTime < completedVideoTime && video.currentTime / video.duration < 0.1) {
      rewatchingVideoId = videoId;
      completedVideoId = null;
    }
  };

  if (!ghostModeActive && !video.paused && isLiveStream()) {
    liveTrackingVideoId = new URLSearchParams(window.location.search).get('v');
    liveLastSampleAt = Date.now();
  }

  // Reached the end of playback — save immediately rather than waiting
  // for the next periodic tick. Critical for very short videos that
  // can start and finish between ticks.
  video.addEventListener('ended', () => {
    if (!isWatchPage() || ghostModeActive || suspendAdTracking()) return;
    const videoId = new URLSearchParams(window.location.search).get('v');
    flushActiveWatchTime(video, videoId, getVideoStreamState(videoId));
    saveProgressImmediate();
  });
  video.addEventListener('pause', () => {
    const videoId = new URLSearchParams(window.location.search).get('v');
    flushActiveWatchTime(video, videoId, getVideoStreamState(videoId));
    if (isWatchPage() && !ghostModeActive && !isAdPlaying() && !video.ended && video.currentTime > 0) {
      saveProgressImmediate();
    }
  });
  video.addEventListener('play', () => {
    if (ghostModeActive || suspendAdTracking()) return;
    const videoId = new URLSearchParams(window.location.search).get('v');
    if (ghostExitBaseline?.videoId === videoId && video.currentTime < ghostExitBaseline.time) {
      ghostExitBaseline.time = 0;
      ghostExitBaseline.progress = 0;
    }
    if (ghostExitBaseline?.videoId === videoId && !ghostExitBaseline.observedPlayback) {
      recordActiveWatchTime(video, videoId, getVideoStreamState(videoId));
    }
    if (isLiveStream()) {
      liveTrackingVideoId = videoId;
      liveLastSampleAt = Date.now();
    }
    detectReplay();
  });
  video.addEventListener('timeupdate', detectReplay);
  video.addEventListener('seeked', () => {
    const videoId = new URLSearchParams(window.location.search).get('v');
    if (videoId && watchTrackingVideoId === videoId && watchLastSampleAt > 0 && Number.isFinite(video.currentTime)) {
      watchLastCurrentTime = video.currentTime;
      watchLastSampleAt = Date.now();
    }
    detectReplay();
  });

  // Re-evaluate the polling rate and retry resume whenever a new video's
  // metadata becomes available (fires again on every src change).
  video.addEventListener('loadedmetadata', () => {
    adjustSaveProgressRate();
    if (typeof resumeVideo === 'function') resumeVideo();
  });

  const player = document.getElementById('movie_player');
  if (player && (!player.dataset || !player.dataset.ytwhAdObserved)) {
    if (player.dataset) player.dataset.ytwhAdObserved = '1';
    new MutationObserver(() => {
      if (!suspendAdTracking() && typeof resumeVideo === 'function') resumeVideo();
    }).observe(player, { attributes: true, attributeFilter: ['class'] });
  }

  adjustSaveProgressRate();
};

//  History Cache (for badges & shelf) 
// Content scripts cannot open the extension's IndexedDB, so we
// request all videos from background.js via messaging and cache
// the result for a short window. This avoids a message round-trip
// on every mutation-observer callback while keeping data fresh.

/** @type {Object[]|null} */
let _historyCache     = null;
/** @type {number} */
let _historyCacheTime = 0;
let _historyCacheGeneration = 0;

// How long (ms) the cache is considered fresh before re-fetching.
const CACHE_TTL_MS = 30000; // 30 seconds

/**
 * getHistoryCache()
 * Returns the cached video array, re-fetching from the background
 * if the cache is stale or empty.
 * @returns {Promise<Object[]>}
 */
const getHistoryCache = () => {
  if (_historyCache && (Date.now() - _historyCacheTime) < CACHE_TTL_MS) {
    return Promise.resolve(_historyCache);
  }
  const generation = _historyCacheGeneration;
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'idb-get-all-videos' }, (response) => {
      if (generation !== _historyCacheGeneration) { resolve(getHistoryCache()); return; }
      _historyCache     = (response && response.videos) || [];
      _historyCacheTime = Date.now();
      resolve(_historyCache);
    });
  });
};

/**
 * invalidateHistoryCache()
 * Forces the next getHistoryCache() call to re-fetch from IDB.
 * Called after saving a new video record so badges update promptly.
 */
const invalidateHistoryCache = () => {
  _historyCacheGeneration += 1;
  _historyCache     = null;
  _historyCacheTime = 0;
};

//  Resume Badges (all pages) 

const BADGE_ATTR = 'data-ytwh-badge';

// Video renderer elements — covers all page layouts including channel
// pages, subscriptions, and recommendations. Shared by the badge tagger
// and the "Mark as watched" menu.
const THUMBNAIL_RENDERERS = [
  'ytd-rich-item-renderer',
  'ytd-video-renderer',
  'ytd-grid-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-reel-item-renderer',
  'ytd-rich-grid-media',
  'ytd-video-list-item-renderer',
  'ytd-playlist-video-renderer',
  'yt-lockup-view-model'
];

const PLAYLIST_CARD_SELECTOR = [
  'ytd-playlist-renderer',
  'ytd-grid-playlist-renderer',
  'ytd-compact-playlist-renderer',
  'ytd-radio-renderer'
].join(', ');

const PLAYLIST_CARD_CHILD_SELECTOR = [
  PLAYLIST_CARD_SELECTOR,
  'yt-collection-thumbnail-view-model',
  'yt-collections-stack',
  'ytd-playlist-thumbnail',
  'ytd-thumbnail-overlay-side-panel-renderer',
  'a[href*="/playlist?list="]'
].join(', ');

const isPlaylistCardRenderer = (renderer) => Boolean(
  renderer && (renderer.matches(PLAYLIST_CARD_SELECTOR) || renderer.querySelector(PLAYLIST_CARD_CHILD_SELECTOR))
);

const clearThumbnailBadges = () => {
  document.querySelectorAll('.ytwh-resume-badge, .ytwh-watched-badge, .ytwh-watch-menu-wrap').forEach(el => el.remove());
  document.querySelectorAll(`[${BADGE_ATTR}]`).forEach(renderer => renderer.removeAttribute(BADGE_ATTR));
};

const injectBadgeStyles = () => {
  if (document.getElementById('ytwh-badge-css')) return;
  const style = document.createElement('style');
  style.id = 'ytwh-badge-css';
  style.textContent = `
    .ytwh-resume-badge {
      position: absolute;
      background: rgba(0, 0, 0, 0.8);
      color: #fff;
      font-size: 11px;
      font-weight: 500;
      padding: 2px 6px;
      border-radius: 3px;
      z-index: 100;
      pointer-events: none;
      font-family: 'Roboto', Arial, sans-serif;
      line-height: 1.3;
    }
    .ytwh-watched-badge {
      position: absolute;
      background: rgba(76, 175, 80, 0.9);
      color: #fff;
      font-size: 11px;
      font-weight: 500;
      padding: 2px 6px;
      border-radius: 3px;
      z-index: 100;
      pointer-events: none;
      font-family: 'Roboto', Arial, sans-serif;
      line-height: 1.3;
    }
  `;
  document.head.appendChild(style);
};

const formatTime = (seconds) => {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s}s`;
};

//  "Mark as watched" Menu (subscriptions/home/channel thumbnails) 

const injectWatchMenuStyles = () => {
  if (document.getElementById('ytwh-watch-menu-css')) return;
  const style = document.createElement('style');
  style.id = 'ytwh-watch-menu-css';

  const isDarkMode = document.documentElement.hasAttribute('dark');
  const menuBg     = isDarkMode ? '#282828' : '#fff';
  const menuBorder = isDarkMode ? '#3f3f3f' : '#e5e5e5';
  const menuText   = isDarkMode ? '#f1f1f1' : '#0f0f0f';
  const menuHover  = isDarkMode ? '#3f3f3f' : '#f2f2f2';

  style.textContent = `
    .ytwh-watch-menu-wrap {
      position: absolute;
      z-index: 101;
    }
    .ytwh-watch-menu-btn {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: none;
      background: rgba(0, 0, 0, 0.75);
      color: #fff;
      font-size: 16px;
      line-height: 1;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      transition: background 0.15s ease, transform 0.15s ease;
      font-family: 'Roboto', Arial, sans-serif;
    }
    .ytwh-watch-menu-btn:hover {
      background: rgba(0, 0, 0, 0.9);
      transform: scale(1.08);
    }
    .ytwh-watch-menu {
      display: none;
      position: absolute;
      top: 32px;
      left: 0;
      background: ${menuBg};
      border: 1px solid ${menuBorder};
      border-radius: 8px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
      min-width: 175px;
      overflow: hidden;
      z-index: 102;
    }
    .ytwh-watch-menu.open {
      display: block;
    }
    .ytwh-watch-menu-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 9px 12px;
      border: none;
      background: transparent;
      color: ${menuText};
      font-family: 'Roboto', Arial, sans-serif;
      font-size: 13px;
      cursor: pointer;
      text-align: left;
      transition: background 0.15s ease;
    }
    .ytwh-watch-menu-item:hover {
      background: ${menuHover};
    }
  `;
  document.head.appendChild(style);
};

// Best-effort metadata extraction from a feed renderer, used to create a
// history record on the fly when a video is manually marked as watched
// before it has ever been played.

const getRendererTitle = (renderer, link) => {
  const titleEl = renderer.querySelector(
    '#video-title, .yt-lockup-metadata-view-model__title, h3 a, [class*="title"] a'
  );
  if (titleEl) {
    const text = titleEl.getAttribute('title') || titleEl.textContent.trim() || titleEl.getAttribute('aria-label');
    if (text && text.trim()) return text.trim();
  }
  if (link) {
    const text = link.getAttribute('title') || link.getAttribute('aria-label');
    if (text && text.trim()) return text.trim();
  }
  return '';
};

const RENDERER_CHANNEL_LINK_SELECTORS = [
  '#byline-container ytd-channel-name a, ytd-channel-name a, #channel-name a',
  '.yt-lockup-byline-view-model a, .yt-content-metadata-view-model__metadata-row a, .ytContentMetadataViewModelMetadataRow a',
  'a[href*="/@"], a[href*="/channel/"], a[href*="/c/"], a[href*="/user/"]'
];

const RENDERER_CHANNEL_TEXT_SELECTORS = [
  '#byline-container ytd-channel-name #text',
  'ytd-channel-name #text',
  '#channel-name #text',
  'ytd-channel-name yt-formatted-string',
  '.yt-lockup-byline-view-model',
  '.yt-content-metadata-view-model__metadata-row',
  '.ytContentMetadataViewModelMetadataRow'
];

const getRendererChannelInfo = (renderer) =>
  extractChannelFromContainer(renderer, RENDERER_CHANNEL_LINK_SELECTORS, RENDERER_CHANNEL_TEXT_SELECTORS)
  || { channel: '', channelUrl: '', channelAvatar: '' };

const getRendererChannel = (renderer) => getRendererChannelInfo(renderer).channel;

const getRendererChannelUrl = (renderer) => getRendererChannelInfo(renderer).channelUrl;

const getRendererChannelAvatar = (renderer) => getRendererChannelInfo(renderer).channelAvatar || '';

/**
 * toggleWatchedForVideo()
 * Delegates watched-state updates to the background so every extension surface
 * uses the same watch-count and completion-event rules.
 */
const toggleWatchedForVideo = (renderer, link, videoId) => {
  chrome.storage.local.get({ watchedThreshold: 95 }, ({ watchedThreshold }) => {
    chrome.runtime.sendMessage({
      type: 'idb-toggle-watched',
      videoId,
      watchedThreshold,
      fallbackVideo: {
        videoId,
        title:         getRendererTitle(renderer, link),
        channel:       getRendererChannel(renderer),
        channelUrl:    getRendererChannelUrl(renderer),
        channelAvatar: getRendererChannelAvatar(renderer),
        time:          0,
        duration:      0
      }
    }, (result) => {
      if (!result?.video) return;
      refreshShelfAfterAction();
    });
  });
};

/**
 * createWatchMenu()
 * Builds the always-visible "⋮" menu button placed in the thumbnail's
 * top-left corner (the bottom-left is already used by resume/watched
 * badges). Currently exposes a single "Mark as watched"/"Reset progress"
 * toggle action.
 */
const createWatchMenu = (renderer, link, videoId, saved) => {
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };

  const wrap = document.createElement('div');
  wrap.className = 'ytwh-watch-menu-wrap';
  wrap.addEventListener('click', stop);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ytwh-watch-menu-btn';
  btn.title = 'More actions';
  btn.textContent = '\u22EE';

  const menu = document.createElement('div');
  menu.className = 'ytwh-watch-menu';

  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'ytwh-watch-menu-item';
  item.textContent = saved && saved.watched ? '\u21A9 Reset progress' : '\u2713 Mark as watched';

  btn.addEventListener('click', (e) => {
    stop(e);
    document.querySelectorAll('.ytwh-watch-menu.open').forEach((m) => { if (m !== menu) m.classList.remove('open'); });
    menu.classList.toggle('open');
  });

  item.addEventListener('click', (e) => {
    stop(e);
    menu.classList.remove('open');
    toggleWatchedForVideo(renderer, link, videoId);
  });

  menu.appendChild(item);
  wrap.appendChild(btn);
  wrap.appendChild(menu);
  return wrap;
};

document.addEventListener('click', () => {
  document.querySelectorAll('.ytwh-watch-menu.open').forEach((m) => m.classList.remove('open'));
});

const tagThumbnails = () => {
  chrome.storage.local.get({ resumeBadges: true, ghostModeActive: false }, (settings) => {
    if (settings.ghostModeActive) {
      clearThumbnailBadges();
      return;
    }

    if (!settings.resumeBadges) return;

    // Use the short-lived in-memory cache to avoid hammering the
    // background service worker on every mutation-observer fire.
    getHistoryCache().then((videos) => {
      // Build a Map keyed by videoId for O(1) lookups during DOM iteration.
      const historyMap = new Map(videos.map((v) => [v.videoId, v]));

      // Target video renderer elements — covers all page layouts including
      // channel pages, subscriptions, playlists, and recommendations.
      const rendererSelector = THUMBNAIL_RENDERERS.join(', ');
      const renderers = document.querySelectorAll(rendererSelector);

      renderers.forEach((renderer) => {
        if (renderer.hasAttribute(BADGE_ATTR)) return;
        if (renderer.closest('[hidden]')) return;
        if (renderer.querySelector(rendererSelector)) return;
        if (isPlaylistCardRenderer(renderer)) return;

        // Find the first watch link to extract the video ID.
        const link = [...renderer.querySelectorAll('a[href*="/watch"]')]
          .find((candidate) => !candidate.closest('#ytwh-pickup-shelf'));
        if (!link) return; // Don't mark — link may not be loaded yet

        renderer.setAttribute(BADGE_ATTR, '');

        try {
          const url     = new URL(link.getAttribute('href'), location.origin);
          const videoId = url.searchParams.get('v');
          if (!videoId) return;

          // Locate the thumbnail purely to measure where it sits, so
          // overlays can be aligned to it visually.
          let thumbnail = renderer.querySelector('yt-thumbnail-view-model');
          if (!thumbnail) {
            thumbnail = renderer.querySelector('[class*="Thumbnail"], #thumbnail, ytd-thumbnail');
          }
          if (!thumbnail) return;

          // Anchor overlays to the top-level renderer instead of the
          // thumbnail subtree. YouTube's hover-preview player renders
          // inside the thumbnail/link and visually covers anything
          // appended there, so we attach higher up and position the
          // overlays using measured offsets instead.
          const rendererStyle = getComputedStyle(renderer);
          if (rendererStyle.position === 'static') renderer.style.position = 'relative';

          const rendererRect  = renderer.getBoundingClientRect();
          const thumbnailRect = thumbnail.getBoundingClientRect();
          const insetTop    = Math.round(thumbnailRect.top  - rendererRect.top)  + 4;
          const insetLeft   = Math.round(thumbnailRect.left - rendererRect.left) + 4;
          const insetBottom = Math.round(rendererRect.bottom - thumbnailRect.bottom) + 4;
          renderer.dataset.ytwhInsetLeft   = String(insetLeft);
          renderer.dataset.ytwhInsetBottom = String(insetBottom);

          const saved = historyMap.get(videoId);

          // "Mark as watched" menu — available on every thumbnail,
          // regardless of whether it has been watched before.
          const menuWrap = createWatchMenu(renderer, link, videoId, saved);
          menuWrap.style.top  = `${insetTop}px`;
          menuWrap.style.left = `${insetLeft}px`;
          renderer.prepend(menuWrap);

          if (!saved) return;
          if (!saved.watched && saved.time < 5) return;

          if (saved.watched) {
            const badge     = document.createElement('span');
            badge.className = 'ytwh-watched-badge';
            badge.textContent = 'Watched';
            badge.style.left   = `${insetLeft}px`;
            badge.style.bottom = `${insetBottom}px`;
            renderer.appendChild(badge);
          } else if (saved.time >= 5) {
            const badge     = document.createElement('span');
            badge.className = 'ytwh-resume-badge';
            badge.textContent = `Resume ${formatTime(saved.time)}`;
            badge.style.left   = `${insetLeft}px`;
            badge.style.bottom = `${insetBottom}px`;
            renderer.appendChild(badge);
          }
        } catch { /* ignore malformed hrefs */ }
      });
    });
  });
};


//  Redirects 

const checkRedirects = () => {
  const path = location.pathname;

  if (path === '/feed/history') {
    chrome.storage.local.get({ historyRedirect: false }, (data) => {
      if (data.historyRedirect) {
        chrome.runtime.sendMessage({ type: 'redirect-history' });
      }
    });
    return;
  }

  if (path === '/' || path === '/shorts/') {
    chrome.storage.local.get({ subsRedirect: false }, (data) => {
      if (data.subsRedirect) {
        location.replace('https://www.youtube.com/feed/subscriptions');
      }
    });
  }
};

//  Hide Shorts on Subscriptions 

const HIDE_SHORTS_ID = 'whyt-hide-shorts-css';

const applyHideShorts = () => {
  chrome.storage.local.get({ hideShorts: false }, (data) => {
    const existing = document.getElementById(HIDE_SHORTS_ID);
    if (data.hideShorts) {
      if (!existing) {
        const style = document.createElement('style');
        style.id = HIDE_SHORTS_ID;
        style.textContent = `
          ytd-rich-item-renderer:has(a[href*="/shorts/"]),
          ytd-video-renderer:has(a[href*="/shorts/"]),
          ytd-grid-video-renderer:has(a[href*="/shorts/"]),
          ytd-reel-shelf-renderer,
          ytd-rich-shelf-renderer[is-shorts] {
            display: none !important;
          }
        `;
        document.head.appendChild(style);
      }
    } else if (existing) {
      existing.remove();
    }
  });
};

//  Subscriptions Pickup Shelf 

const PICKUP_SHELF_ID = 'ytwh-pickup-shelf';
const PICKUP_SHELF_CSS_ID = 'ytwh-shelf-css';

const injectPickupShelfStyles = () => {
  if (document.getElementById(PICKUP_SHELF_CSS_ID)) return;
  const style = document.createElement('style');
  style.id = PICKUP_SHELF_CSS_ID;
  
  // Detect YouTube theme and use appropriate fallback colors
  const isDarkMode = document.documentElement.hasAttribute('dark');
  const textColor = isDarkMode ? '#f1f1f1' : '#0f0f0f';
  const textSecondary = isDarkMode ? '#aaaaaa' : '#606060';
  const chipBg = isDarkMode ? '#232323' : '#f9f9f9';
  const chipBgHover = isDarkMode ? '#2a2a2a' : '#ececec';
  const chipBorder = isDarkMode ? '#333' : '#e5e5e5';
  const chipBorderHover = isDarkMode ? '#444' : '#d3d3d3';
  const scrollTrack = isDarkMode ? '#1a1a1a' : '#e0e0e0';
  const scrollThumb = isDarkMode ? '#555' : '#bdbdbd';
  
  style.textContent = `
    #ytwh-pickup-shelf {
      --shelf-text: var(--yt-spec-text-primary, ${textColor});
      --shelf-text-secondary: var(--yt-spec-text-secondary, ${textSecondary});
      --shelf-chip-bg: var(--yt-spec-badge-chip-background, ${chipBg});
      --shelf-chip-hover: var(--yt-spec-10-percent-layer, ${chipBgHover});
      --shelf-chip-border: var(--yt-spec-outline, ${chipBorder});
      --shelf-chip-border-hover: var(--yt-spec-outline, ${chipBorderHover});
      --shelf-scrollbar-track: var(--yt-spec-general-background-b, ${scrollTrack});
      --shelf-scrollbar-thumb: var(--yt-spec-10-percent-layer, ${scrollThumb});
      --shelf-link-hover: var(--yt-spec-call-to-action, #065fd4);
      display: flex;
      flex-direction: column;
      padding: 16px 24px 16px;
      box-sizing: border-box;
      font-family: 'Roboto', Arial, sans-serif;
      background: transparent;      width: 100%;
      overflow: hidden;    }
    #ytwh-shelf-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
    }
    .whyt-shelf-title {
      font-size: 18px;
      font-weight: 700;
      color: var(--shelf-text);
      line-height: 1.4;
      letter-spacing: -0.5px;
    }
    .whyt-chip {
      display: inline-flex;
      align-items: center;
      padding: 8px 16px;
      border-radius: 20px;
      border: 1px solid var(--shelf-chip-border);
      background: var(--shelf-chip-bg);
      color: var(--shelf-text);
      font-family: 'Roboto', Arial, sans-serif;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s ease;
      text-transform: capitalize;
    }
    .whyt-chip:hover {
      background: var(--shelf-chip-hover);
      border-color: var(--shelf-chip-border-hover);
    }
    #ytwh-shelf-videos {
      display: flex;
      flex-direction: row;
      gap: 8px;
      overflow-x: auto;
      overflow-y: hidden;
      width: 100%;
      padding-bottom: 8px;
      box-sizing: border-box;
      scrollbar-color: var(--shelf-scrollbar-thumb) var(--shelf-scrollbar-track);
      scrollbar-width: thin;
    }
    #ytwh-shelf-videos::-webkit-scrollbar {
      height: 8px;
      background: var(--shelf-scrollbar-track);
    }
    #ytwh-shelf-videos::-webkit-scrollbar-thumb {
      background: var(--shelf-scrollbar-thumb);
      border-radius: 4px;
    }
    .ytwh-video-card { position: relative; }
    .ytwh-shelf-card-link { text-decoration: none; color: inherit; }
    .ytwh-shelf-menu-btn {
      position: absolute; right: 5px; top: 5px; z-index: 2;
      width: 32px; height: 32px; border: 0; border-radius: 50%;
      background: rgba(0,0,0,.8); color: white; cursor: pointer; font-size: 20px;
    }
    .ytwh-shelf-menu-btn:focus-visible, .ytwh-shelf-menu button:focus-visible,
    .whyt-chip:focus-visible { outline: 3px solid #3ea6ff; outline-offset: 2px; }
    .ytwh-shelf-menu {
      position: fixed; z-index: 2147483647; min-width: 185px;
      background: ${chipBg}; border: 1px solid ${chipBorder}; border-radius: 8px;
      box-shadow: 0 4px 16px rgba(0,0,0,.35); padding: 4px;
    }
    .ytwh-shelf-menu button {
      display: block; width: 100%; border: 0; background: transparent;
      color: ${textColor}; text-align: left; padding: 10px; cursor: pointer;
    }
    .ytwh-shelf-menu button:hover { background: ${chipBgHover}; }
    .ytwh-shelf-load-more {
      align-self: flex-start;
      /* Center the 44px button against the 210px-wide 16:9 thumbnail. */
      margin-top: 37px;
      flex: 0 0 auto;
      width: 44px;
      height: 44px;
      padding: 0;
      justify-content: center;
      border-radius: 50%;
    }
    .ytwh-shelf-load-more svg {
      width: 20px;
      height: 20px;
      fill: none;
      stroke: currentColor;
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
      transition: transform 0.2s ease;
    }
    .ytwh-shelf-load-more:hover svg { transform: translateX(2px); }
    #ytwh-shelf-videos .ytwh-shelf-load-more[hidden] { display: none; }
    .ytwh-shelf-announcement { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .ytwh-video-card {
      flex: 0 0 auto;
      width: 210px;
      min-width: 210px;
      text-decoration: none;
      color: inherit;
      display: flex;
      flex-direction: column;
      transition: transform var(--transition);
    }
    .ytwh-video-card:hover {
      transform: translateY(-3px);
    }
    .ytwh-thumb-wrap {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      border-radius: 8px;
      overflow: hidden;
      background: #000;
      flex-shrink: 0;
      transition: transform var(--transition);
    }
    .ytwh-video-card:hover .ytwh-thumb-wrap {
      transform: scale(1.03);
    }
    .ytwh-thumb-wrap img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .ytwh-time-badge {
      position: absolute;
      bottom: 4px;
      right: 6px;
      background: rgba(0,0,0,0.85);
      color: #fff;
      font-size: 11px;
      font-weight: 500;
      padding: 2px 6px;
      border-radius: 4px;
      font-family: 'Roboto', Arial, sans-serif;
      pointer-events: none;
    }
    .ytwh-time-badge.watched {
      background: rgba(76,175,80,0.9);
    }
    .ytwh-video-info {
      padding: 6px 0 0;
    }
    .ytwh-video-title {
      font-size: 13px;
      font-weight: 500;
      color: var(--shelf-text);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      line-height: 1.4;
      margin-bottom: 2px;
    }
    .ytwh-video-channel {
      font-size: 12px;
      color: var(--shelf-text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-decoration: none;
      transition: color 0.15s ease;
    }
    .ytwh-video-channel:hover {
      color: var(--shelf-link-hover);
      text-decoration: underline;
    }
  `;
  document.head.appendChild(style);
};

let shelfMenu = null;
let shelfMenuButton = null;
const closeShelfMenu = (restoreFocus = false) => {
  if (!shelfMenu) return;
  shelfMenu.remove();
  shelfMenu = null;
  if (shelfMenuButton) {
    shelfMenuButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus && shelfMenuButton.isConnected) shelfMenuButton.focus();
  }
  shelfMenuButton = null;
};

document.addEventListener('click', (event) => {
  if (shelfMenu && !shelfMenu.contains(event.target) && event.target !== shelfMenuButton) closeShelfMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && shelfMenu) { event.preventDefault(); closeShelfMenu(true); }
});

const refreshShelfAfterAction = () => {
  invalidateHistoryCache();
  clearThumbnailBadges();
  debouncedTagThumbnails();
  updateShelfState();
};

const positionShelfMenu = () => {
  if (!shelfMenu || !shelfMenuButton) return;
  const rect = shelfMenuButton.getBoundingClientRect();
  const rowRect = shelfMenuButton.closest('#ytwh-shelf-videos').getBoundingClientRect();
  if (rect.right <= rowRect.left || rect.left >= rowRect.right || rect.bottom <= 0 || rect.top >= window.innerHeight) { closeShelfMenu(); return; }
  const menuRect = shelfMenu.getBoundingClientRect();
  shelfMenu.style.left = `${Math.max(4, Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 4))}px`;
  shelfMenu.style.top = `${Math.max(4, Math.min(rect.bottom + 4, window.innerHeight - menuRect.height - 4))}px`;
};

window.addEventListener('scroll', positionShelfMenu, true);
window.addEventListener('resize', positionShelfMenu);

const openShelfMenu = (button, video) => {
  if (shelfMenuButton === button) { closeShelfMenu(true); return; }
  closeShelfMenu();
  shelfMenuButton = button;
  button.setAttribute('aria-expanded', 'true');
  const menu = document.createElement('div');
  menu.className = 'ytwh-shelf-menu';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', `Actions for ${video.title || 'video'}`);
  shelfMenu = menu;
  const actions = [
    ['Mark as watched', 'mark'], ['Reset progress', 'reset'],
    ['Copy link', 'copy'], ['Remove from history', 'delete']
  ];
  actions.forEach(([label, action]) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.textContent = label;
    item.addEventListener('click', (event) => {
      event.stopPropagation();
      closeShelfMenu(action === 'copy');
      if (action === 'copy') {
        navigator.clipboard.writeText(`https://www.youtube.com/watch?v=${encodeURIComponent(video.videoId)}`).catch(console.error);
        return;
      }
      const message = action === 'delete'
        ? { type: 'idb-delete-video', videoId: video.videoId }
        : { type: 'idb-toggle-watched', videoId: video.videoId, action };
      chrome.runtime.sendMessage(message, (result) => {
        if (result && (result.ok || result.video)) refreshShelfAfterAction();
      });
    });
    menu.appendChild(item);
  });
  document.body.appendChild(menu);
  positionShelfMenu();
  menu.querySelector('button').focus();
};

const buildShelfVideoCard = (video) => {
  const card = document.createElement('div');
  card.className = 'ytwh-video-card';
  card.dataset.videoId = video.videoId;
  card._ytwhSignature = JSON.stringify(video);

  const link = document.createElement('a');
  link.className = 'ytwh-shelf-card-link';
  link.href = getVideoUrl(video);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.addEventListener('click', (event) => event.stopPropagation());

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'ytwh-thumb-wrap';
  const img = document.createElement('img');
  img.src = getVideoThumbnailUrl(video.videoId);
  img.alt = '';
  img.loading = 'lazy';
  const badge = document.createElement('span');
  badge.className = 'ytwh-time-badge';
  const seconds = Math.max(0, Math.round(video.time || 0));
  badge.textContent = `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  thumbWrap.append(img, badge);
  const info = document.createElement('div');
  info.className = 'ytwh-video-info';
  const title = document.createElement('div');
  title.className = 'ytwh-video-title';
  title.textContent = video.title;
  info.appendChild(title);
  link.append(thumbWrap, info);
  card.appendChild(link);
  if (video.channel) {
    const channel = document.createElement('a');
    channel.className = 'ytwh-video-channel';
    channel.textContent = video.channel;
    const safe = typeof video.channelUrl === 'string' &&
      (video.channelUrl.startsWith('https://www.youtube.com/') || video.channelUrl.startsWith('/'));
    channel.href = safe ? video.channelUrl : '#';
    channel.target = '_blank';
    channel.rel = 'noopener noreferrer';
    channel.addEventListener('click', (event) => event.stopPropagation());
    card.appendChild(channel);
  }
  const menuButton = document.createElement('button');
  menuButton.type = 'button';
  menuButton.className = 'ytwh-shelf-menu-btn';
  menuButton.setAttribute('aria-label', `More actions for ${video.title || 'video'}`);
  menuButton.setAttribute('aria-expanded', 'false');
  menuButton.textContent = '\u22ee';
  menuButton.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); openShelfMenu(menuButton, video); });
  card.appendChild(menuButton);
  return card;
};

const createViewAllChip = () => {
  const btn = document.createElement('button');
  btn.className = 'whyt-chip';
  btn.textContent = 'View All History';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    chrome.runtime.sendMessage({ type: 'open-history-tab' });
  });
  return btn;
};

const SHELF_PAGE_SIZE = 15;
let shelfCapacity = SHELF_PAGE_SIZE;
let shelfUpdateGeneration = 0;
let shelfEligibleVideos = [];
let shelfRetryTimer = null;

const getShelfContainer = () => {
  // YouTube keeps inactive SPA pages in the DOM. Never mount in a hidden feed.
  const browsePages = [...document.querySelectorAll('ytd-browse')];
  const browse = browsePages.find((page) => !page.closest('[hidden]') &&
    (!page.getAttribute('page-subtype') || page.getAttribute('page-subtype') ===
      (location.pathname === '/' ? 'home' : 'subscriptions')));
  if (browsePages.length && !browse) return null;
  const root = browse || document;
  const feed = [...root.querySelectorAll('ytd-rich-grid-renderer #contents, ytd-section-list-renderer #contents, #primary #contents')]
    .find((element) => !element.closest('[hidden]'));
  // Signed-out/empty feeds may have only a promo renderer, without feed contents.
  // Stay inside YouTube's browse page; never fall back to the app or document body.
  return feed || (browse && (browse.querySelector('#primary:not([hidden])') || browse));
};

const scheduleShelfUpdate = () => {
  if (shelfRetryTimer !== null) return;
  shelfRetryTimer = setTimeout(() => {
    shelfRetryTimer = null;
    updateShelfState();
  }, 800);
};

const getEligibleShelfVideos = (history) => history
  .filter((video) => !video.watched && !video.live && video.time >= 5)
  .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0) || a.videoId.localeCompare(b.videoId));

const renderShelfVideos = (shelf) => {
  const row = shelf.querySelector('#ytwh-shelf-videos');
  const scrollLeft = row.scrollLeft;
  const desired = shelfEligibleVideos.slice(0, shelfCapacity);
  const ids = new Set(desired.map((video) => video.videoId));
  row.querySelectorAll('.ytwh-video-card').forEach((card) => { if (!ids.has(card.dataset.videoId)) card.remove(); });
  const existing = new Map([...row.querySelectorAll('.ytwh-video-card')].map((card) => [card.dataset.videoId, card]));
  const loadMore = row.querySelector('.ytwh-shelf-load-more');
  desired.forEach((video) => {
    let card = existing.get(video.videoId);
    if (card && card._ytwhSignature !== JSON.stringify(video)) { card.remove(); card = null; }
    if (!card) card = buildShelfVideoCard(video);
    row.insertBefore(card, loadMore);
  });
  loadMore.hidden = desired.length >= shelfEligibleVideos.length;
  row.scrollLeft = scrollLeft;
};

const updateShelfState = () => {
  clearTimeout(shelfRetryTimer);
  shelfRetryTimer = null;
  const generation = ++shelfUpdateGeneration;
  const path = location.pathname;
  if (path !== '/' && path !== '/feed/subscriptions') {
    shelfEligibleVideos = [];
    closeShelfMenu();
    document.getElementById(PICKUP_SHELF_ID)?.remove();
    return;
  }
  chrome.storage.local.get({ pickupShelf: true, ghostModeActive: false, subsRedirect: false }, (settings) => {
    if (generation !== shelfUpdateGeneration || location.pathname !== path) return;
    if (!settings.pickupShelf || settings.ghostModeActive || (path === '/' && settings.subsRedirect)) {
      shelfEligibleVideos = [];
      closeShelfMenu();
      document.getElementById(PICKUP_SHELF_ID)?.remove();
      return;
    }
    getHistoryCache().then((history) => {
      if (generation !== shelfUpdateGeneration || location.pathname !== path) return;
      shelfEligibleVideos = getEligibleShelfVideos(history);
      if (!shelfEligibleVideos.length) {
        closeShelfMenu();
        document.getElementById(PICKUP_SHELF_ID)?.remove();
        return;
      }
      const feed = getShelfContainer();
      if (!feed) {
        document.getElementById(PICKUP_SHELF_ID)?.remove();
        scheduleShelfUpdate();
        return;
      }
      let shelf = document.getElementById(PICKUP_SHELF_ID);
      if (!shelf) {
        injectPickupShelfStyles();
        shelf = document.createElement('div');
        shelf.id = PICKUP_SHELF_ID;
        const header = document.createElement('div');
        header.id = 'ytwh-shelf-header';
        const title = document.createElement('span');
        title.className = 'whyt-shelf-title';
        title.textContent = 'Continue Watching';
        header.append(title, createViewAllChip());
        const announcement = document.createElement('div');
        announcement.className = 'ytwh-shelf-announcement';
        announcement.setAttribute('aria-live', 'polite');
        const row = document.createElement('div');
        row.id = 'ytwh-shelf-videos';
        row.addEventListener('scroll', positionShelfMenu, { passive: true });
        row.addEventListener('wheel', (event) => {
          if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
          const multiplier = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? row.clientWidth : 1;
          row.scrollLeft += event.deltaY * multiplier;
          event.preventDefault();
        }, { passive: false });
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'whyt-chip ytwh-shelf-load-more';
        more.title = 'Load more videos';
        more.setAttribute('aria-label', 'Load more');
        const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        arrow.setAttribute('viewBox', '0 0 24 24');
        arrow.setAttribute('aria-hidden', 'true');
        const arrowPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        arrowPath.setAttribute('d', 'M5 12h14m-6-6 6 6-6 6');
        arrow.appendChild(arrowPath);
        more.appendChild(arrow);
        more.addEventListener('click', (event) => {
          event.preventDefault(); event.stopPropagation();
          if (shelfCapacity >= shelfEligibleVideos.length) return;
          const before = Math.min(shelfCapacity, shelfEligibleVideos.length);
          shelfCapacity += SHELF_PAGE_SIZE;
          renderShelfVideos(shelf);
          const added = Math.min(shelfCapacity, shelfEligibleVideos.length) - before;
          announcement.textContent = `${added} ${added === 1 ? 'video' : 'videos'} added`;
          if (more.hidden) row.querySelectorAll('.ytwh-video-card')[before]?.querySelector('.ytwh-shelf-card-link')?.focus({ preventScroll: true });
          else more.focus({ preventScroll: true });
        });
        row.appendChild(more);
        shelf.append(header, announcement, row);
      }
      if (shelf.parentElement !== feed) feed.prepend(shelf);
      renderShelfVideos(shelf);
    });
  });
};

//  Observers & Timers 

let badgeTimer = null;
const debouncedTagThumbnails = () => {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(tagThumbnails, 500);
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;

  if (changes.ghostModeActive) {
    recordingGeneration += 1;
    ghostModeActive = Boolean(changes.ghostModeActive.newValue);
    // Discard the partial buffer at either boundary; never credit ghost time.
    resetRecordingTracking();
    const video = getWatchVideo();
    const videoId = new URLSearchParams(window.location.search).get('v');
    ghostExitBaseline = !ghostModeActive && video && videoId
      ? {
        videoId,
        progress: Number.isFinite(video.duration) && video.duration > 0 ? video.currentTime / video.duration : 0,
        time: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        token: `${Date.now()}-${Math.random()}`,
        observedPlayback: false
      }
      : null;
    if (ghostExitBaseline && !video.paused && (!document.hidden || countBackgroundPlayback)) {
      const streamState = getVideoStreamState(videoId);
      recordActiveWatchTime(video, videoId, streamState);
      if (streamState === 'live') {
        liveTrackingVideoId = videoId;
        liveLastSampleAt = Date.now();
      }
    }
    if (changes.ghostModeActive.newValue) {
      clearThumbnailBadges();
    } else {
      debouncedTagThumbnails();
    }
    updateShelfState();
  }

  if (changes.watchedThreshold && typeof changes.watchedThreshold.newValue === 'number') {
    cachedWatchedThreshold = changes.watchedThreshold.newValue;
  }

  if (changes.countBackgroundPlayback) {
    countBackgroundPlayback = Boolean(changes.countBackgroundPlayback.newValue);
    if (!countBackgroundPlayback && document.hidden) {
      const video = getWatchVideo();
      const videoId = new URLSearchParams(window.location.search).get('v');
      flushActiveWatchTime(video, videoId, getVideoStreamState(videoId));
    }
  }

  // Shelf visibility toggles; history changes are handled by cache
  // invalidation inside _doSaveProgressInternal rather than here,
  // since history now lives in IndexedDB (not chrome.storage.local).
  if ('pickupShelf' in changes || 'subsRedirect' in changes) {
    updateShelfState();
  }

  if ('showBackupReminder' in changes) {
    if (changes.showBackupReminder.newValue) {
      checkBackupReminder();
    } else {
      removeBackupBanner();
    }
  }
});

let lastUrl = location.href;
const observer = new MutationObserver(() => {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    shelfCapacity = SHELF_PAGE_SIZE;
    closeShelfMenu();
    flushActiveWatchTime(null, watchTrackingVideoId, watchTrackingState);
    resumeAppliedVideoId = null;
    resumePendingVideoId = null;
    rewatchingVideoId = null;
    completedVideoId = null;
    if (!isWatchPage() || new URLSearchParams(window.location.search).get('v') !== ghostExitBaseline?.videoId) {
      ghostExitBaseline = null;
    }
    liveTrackingVideoId = null;
    liveLastSampleAt = 0;
    watchTrackingVideoId = null;
    watchTrackingState = null;
    watchLastSampleAt = 0;
    watchLastCurrentTime = 0;
    checkRedirects();
    applyHideShorts();
    updateShelfState();
    setTimeout(resumeVideo, 1000);
    setTimeout(attachVideoLifecycleListeners, 1000);
  }
  // Reuse the existing observer when YouTube replaces a feed after navigation.
  const shelf = document.getElementById(PICKUP_SHELF_ID);
  if (shelfEligibleVideos.length && (location.pathname === '/' || location.pathname === '/feed/subscriptions') &&
      (!shelf || shelf.parentElement !== getShelfContainer())) scheduleShelfUpdate();
  if (isWatchPage()) {
    attachVideoLifecycleListeners();
  }
  debouncedTagThumbnails();
});
observer.observe(document.body, { childList: true, subtree: true });
// Save the outgoing watch video before YouTube mutates the URL and swaps the player source.
document.addEventListener('yt-navigate-start', () => {
  if (!isWatchPage()) return;
  const video = getWatchVideo();
  const videoId = new URLSearchParams(window.location.search).get('v');
  flushActiveWatchTime(video, videoId, getVideoStreamState(videoId));
  saveProgressSync();
});
// Some SPA transitions only change attributes on retained page elements.
document.addEventListener('yt-navigate-finish', () => {
  shelfCapacity = SHELF_PAGE_SIZE;
  checkRedirects();
  updateShelfState();
  if (isWatchPage()) {
    attachVideoLifecycleListeners();
    resumeVideo();
  }
});

//  Backup Reminder Banner 

const BACKUP_BANNER_ID = 'ytwh-backup-banner';
const BACKUP_BANNER_CSS_ID = 'ytwh-backup-banner-css';

const injectBackupBannerStyles = () => {
  if (document.getElementById(BACKUP_BANNER_CSS_ID)) return;
  const style = document.createElement('style');
  style.id = BACKUP_BANNER_CSS_ID;
  
  // Detect YouTube theme
  const isDarkMode = document.documentElement.hasAttribute('dark');
  const bgColor = isDarkMode ? '#1f1f1f' : '#fff';
  const borderColor = isDarkMode ? '#333' : '#e0e0e0';
  const textColor = isDarkMode ? '#f1f1f1' : '#0f0f0f';
  const subTextColor = isDarkMode ? '#aaaaaa' : '#606060';
  const chipBg = isDarkMode ? '#232323' : '#f9f9f9';
  const chipBgHover = isDarkMode ? '#2a2a2a' : '#ececec';
  const chipBorder = isDarkMode ? '#333' : '#e5e5e5';
  const chipBorderHover = isDarkMode ? '#444' : '#d3d3d3';
  
  style.textContent = `
    #ytwh-backup-banner {
      position: fixed; top: 56px; left: 50%; transform: translateX(-50%);
      z-index: 9999; display: grid; grid-template-columns: minmax(0, 1fr) auto;
      align-items: center; gap: 12px;
      background: ${bgColor}; border: 1px solid ${borderColor};
      border-radius: 8px; padding: 12px 16px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.18);
      font-family: 'Roboto', Arial, sans-serif; font-size: 13px;
      color: ${textColor}; max-width: min(620px, calc(100vw - 32px)); width: max-content;
    }
    #ytwh-backup-banner-msg {
      color: ${subTextColor};
      flex: 1;
      font-size: 14px;
      line-height: 1.35;
    }
    .ytwh-backup-link {
      color: ${textColor};
      text-decoration: underline;
      white-space: nowrap;
    }
    .ytwh-backup-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .ytwh-backup-btn {
      display: inline-flex; align-items: center; padding: 8px 16px;
      border-radius: 20px; border: 1px solid ${chipBorder};
      background: ${chipBg}; color: ${textColor};
      font-family: 'Roboto', Arial, sans-serif; font-size: 14px; font-weight: 600;
      cursor: pointer; white-space: nowrap; flex-shrink: 0;
      transition: all 0.2s ease;
    }
    .ytwh-backup-btn:hover {
      background: ${chipBgHover};
      border-color: ${chipBorderHover};
    }
    .ytwh-backup-btn.dismiss {
      background: transparent;
      color: ${subTextColor};
    }
    .ytwh-backup-btn.dismiss:hover {
      background: ${chipBg};
      color: ${textColor};
    }
    @media (max-width: 600px) {
      #ytwh-backup-banner {
        grid-template-columns: 1fr;
        width: calc(100vw - 32px);
      }
      .ytwh-backup-actions {
        justify-content: flex-end;
      }
    }
  `;
  document.head.appendChild(style);
};

const removeBackupBanner = () => {
  document.getElementById(BACKUP_BANNER_ID)?.remove();
};

const injectBackupBanner = (message) => {

  if (document.getElementById(BACKUP_BANNER_ID)) {
    return;
  }

  injectBackupBannerStyles();

  const banner = document.createElement('div');
  banner.id = BACKUP_BANNER_ID;

  const msg = document.createElement('span');
  msg.id = 'ytwh-backup-banner-msg';
  msg.append(message, ' ');
  const howItWorksLink = document.createElement('a');
  howItWorksLink.className = 'ytwh-backup-link';
  howItWorksLink.href = chrome.runtime.getURL('how-it-works.html');
  howItWorksLink.target = '_blank';
  howItWorksLink.rel = 'noopener noreferrer';
  howItWorksLink.textContent = 'How it works';
  msg.appendChild(howItWorksLink);

  const backupBtn = document.createElement('button');
  backupBtn.className = 'ytwh-backup-btn';
  backupBtn.textContent = 'Back up now';
  backupBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'open-options-export' });
    removeBackupBanner();
  });

  const dismissBtn = document.createElement('button');
  dismissBtn.className = 'ytwh-backup-btn dismiss';
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'dismiss-backup-reminder' });
    removeBackupBanner();
  });

  const actions = document.createElement('div');
  actions.className = 'ytwh-backup-actions';
  actions.appendChild(backupBtn);
  actions.appendChild(dismissBtn);
  banner.appendChild(msg);
  banner.appendChild(actions);
  document.body.appendChild(banner);

};

const checkBackupReminder = () => {
  chrome.storage.local.get(
    { firstTimeSetupComplete: false, showBackupReminder: false, lastBackupTimestamp: 0 },
    (data) => {
    if (!data.firstTimeSetupComplete || !data.showBackupReminder) return;

    if (!data.lastBackupTimestamp) {
      injectBackupBanner('No backup has been recorded yet. Your watch history is stored locally. Back it up regularly.');
      return;
    }

    chrome.runtime.sendMessage(
      { type: 'idb-count-videos-since', timestamp: data.lastBackupTimestamp },
      (response) => {
        if (chrome.runtime.lastError) {
          injectBackupBanner('Your watch history is stored locally. Back it up regularly.');
          return;
        }
        const count = response && typeof response.count === 'number' ? response.count : 0;
        const videoLabel = count === 1 ? 'video' : 'videos';
        injectBackupBanner(`You have ${count} ${videoLabel} in your history since your last backup. Your data is stored locally.`);
      }
    );
    }
  );
};

//  YouTube Theme Sync 
const syncYouTubeTheme = () => {
  const theme = document.documentElement.hasAttribute('dark') ? 'dark' : 'light';
  chrome.storage.local.set({ youtubeTheme: theme });
};

const themeObserver = new MutationObserver(syncYouTubeTheme);
themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['dark'] });
syncYouTubeTheme();

// Ignore an initial read if a change notification has already superseded it.
const initialRecordingGeneration = recordingGeneration;
chrome.storage.local.get({ ghostModeActive: false }, (data) => {
  if (recordingGeneration !== initialRecordingGeneration) return;
  ghostModeActive = Boolean(data.ghostModeActive);
  resetRecordingTracking();
});

// Initial triggers
checkRedirects();
applyHideShorts();
// Only load the shelf if we're not redirecting from home to subscriptions
chrome.storage.local.get({ subsRedirect: false }, (data) => {
  const isHome = location.pathname === '/';
  if (!(isHome && data.subsRedirect)) {
    updateShelfState();
  }
});
injectBadgeStyles();
injectWatchMenuStyles();
setTimeout(resumeVideo, 1500);
setTimeout(attachVideoLifecycleListeners, 1500);
adjustSaveProgressRate();
setTimeout(tagThumbnails, 2000);
checkBackupReminder();
chrome.storage.local.get({ countBackgroundPlayback: false, watchedThreshold: 95 }, (data) => {
  countBackgroundPlayback = Boolean(data.countBackgroundPlayback);
  if (typeof data.watchedThreshold === 'number') cachedWatchedThreshold = data.watchedThreshold;
});

// Save progress on tab close, navigation, or visibility change
window.addEventListener('beforeunload', () => {
  const video = getWatchVideo();
  const videoId = new URLSearchParams(window.location.search).get('v');
  flushActiveWatchTime(video, videoId, getVideoStreamState(videoId));
  saveProgressSync();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !countBackgroundPlayback) {
    const video = getWatchVideo();
    const videoId = new URLSearchParams(window.location.search).get('v');
    flushActiveWatchTime(video, videoId, getVideoStreamState(videoId));
    saveProgressSync();
  }
});
window.addEventListener('popstate', () => {
  // popstate fires after location.search has already switched to the target URL,
  // while <video> and document.title still hold the outgoing video's state.
  flushActiveWatchTime(null, watchTrackingVideoId, watchTrackingState);
});
