/**
 * Channels page. Aggregates local YouTube history by channel, ordered by
 * most unique videos watched by default, with favorite channel pinning.
 */

const statChannelsEl     = document.getElementById('stat-channels');
const statPinnedEl       = document.getElementById('stat-pinned');
const statVideosEl       = document.getElementById('stat-videos');
const searchInput        = document.getElementById('search-input');
const pinnedOnlyToggle   = document.getElementById('pinned-only-toggle');
const sortSelect         = document.getElementById('sort-select');
const pinnedSection      = document.getElementById('pinned-section');
const pinnedCountBadge   = document.getElementById('pinned-count-badge');
const pinnedContainer    = document.getElementById('pinned-channels-container');
const allSection         = document.getElementById('all-channels-section');
const allHeader          = document.getElementById('all-channels-header');
const allHeading         = document.getElementById('all-channels-heading');
const allCountBadge      = document.getElementById('all-count-badge');
const channelsContainer  = document.getElementById('channels-container');
const loadMoreBtn        = document.getElementById('load-more-btn');

const manifest = chrome.runtime.getManifest();
document.getElementById('version-number').textContent = manifest.version;

const PAGE_SIZE = 30;
let allChannels = [];
let pinnedKeys = [];
let filteredOtherChannels = [];
let currentIndex = 0;

const showToast = (message) => {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
};

const formatLastWatched = (timestamp) => {
  if (typeof timestamp !== 'number' || timestamp <= 0) return '';
  return `Last watched ${new Date(timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

const togglePinChannel = (entry) => {
  const currentlyPinned = isChannelPinned(entry, pinnedKeys);
  const matchingKeys = new Set([entry.key, entry.urlKey, entry.nameKey].filter(Boolean));
  let nextPinned;

  if (currentlyPinned) {
    nextPinned = pinnedKeys.filter((key) => !matchingKeys.has(key));
  } else {
    const cleaned = pinnedKeys.filter((key) => !matchingKeys.has(key));
    nextPinned = [entry.key, ...cleaned];
  }

  pinnedKeys = nextPinned;
  chrome.storage.local.set({ pinnedChannels: nextPinned }, () => {
    showToast(currentlyPinned ? `Unpinned ${entry.channel}` : `Pinned ${entry.channel}`);
    applyFilters(true);
  });
};

const buildChannelMedia = (entry) => {
  const hasAvatar = isSafeChannelAvatarUrl(entry.channelAvatar);
  const fallbackThumb = entry.latestVideoId ? getVideoThumbnailUrl(entry.latestVideoId) : '';

  if (hasAvatar || fallbackThumb) {
    const img = document.createElement('img');
    img.className = hasAvatar ? 'channel-media channel-avatar' : 'channel-media channel-thumb-fallback';
    img.src = hasAvatar ? entry.channelAvatar : fallbackThumb;
    img.alt = '';
    img.loading = 'lazy';

    if (hasAvatar && fallbackThumb) {
      img.addEventListener('error', () => {
        if (img.dataset.fallbackApplied) return;
        img.dataset.fallbackApplied = '1';
        img.src = fallbackThumb;
        img.className = 'channel-media channel-thumb-fallback';
      });
    }
    return img;
  }

  const monogram = document.createElement('div');
  monogram.className = 'channel-media channel-monogram';
  monogram.setAttribute('aria-hidden', 'true');
  monogram.textContent = entry.channel.charAt(0).toUpperCase() || '?';
  return monogram;
};

const buildChannelCard = (entry, pinned) => {
  const card = document.createElement('article');
  card.className = pinned ? 'channel-card pinned' : 'channel-card';
  card.dataset.channelKey = entry.key;

  const historyHref = `history.html?channel=${encodeURIComponent(entry.channel)}`;
  const safeChannelHref = isSafeChannelUrl(entry.channelUrl) ? entry.channelUrl : '';

  const top = document.createElement('div');
  top.className = 'channel-card-top';

  const mediaLink = document.createElement('a');
  mediaLink.className = 'channel-media-link';
  mediaLink.href = safeChannelHref || historyHref;
  if (safeChannelHref) {
    mediaLink.target = '_blank';
    mediaLink.rel = 'noopener noreferrer';
  }
  mediaLink.setAttribute('aria-label', entry.channel);
  mediaLink.appendChild(buildChannelMedia(entry));

  const heading = document.createElement('div');
  heading.className = 'channel-card-heading';

  const nameLink = document.createElement('a');
  nameLink.className = 'channel-name';
  nameLink.textContent = entry.channel;
  nameLink.title = entry.channel;
  nameLink.href = safeChannelHref || historyHref;
  if (safeChannelHref) {
    nameLink.target = '_blank';
    nameLink.rel = 'noopener noreferrer';
  }
  heading.appendChild(nameLink);

  const lastWatchedText = formatLastWatched(entry.lastWatchedAt);
  if (lastWatchedText) {
    const sub = document.createElement('div');
    sub.className = 'channel-sub';
    sub.textContent = lastWatchedText;
    heading.appendChild(sub);
  }

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = pinned ? 'channel-pin-btn pinned' : 'channel-pin-btn';
  pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
  pinBtn.setAttribute('aria-label', pinned ? `Unpin ${entry.channel}` : `Pin ${entry.channel}`);
  pinBtn.title = pinned ? 'Unpin channel' : 'Pin channel';
  pinBtn.textContent = pinned ? '\u2605' : '\u2606';
  pinBtn.addEventListener('click', () => togglePinChannel(entry));

  top.append(mediaLink, heading, pinBtn);

  const stats = document.createElement('div');
  stats.className = 'channel-stats';

  const videosPill = document.createElement('span');
  videosPill.className = 'channel-stat-pill primary';
  videosPill.textContent = entry.videoCount === 1 ? '1 video' : `${entry.videoCount.toLocaleString()} videos`;
  stats.appendChild(videosPill);

  const watchesPill = document.createElement('span');
  watchesPill.className = 'channel-stat-pill';
  watchesPill.textContent = entry.totalWatches === 1 ? '1 watch' : `${entry.totalWatches.toLocaleString()} watches`;
  stats.appendChild(watchesPill);

  if (entry.watchSeconds >= 60) {
    const timePill = document.createElement('span');
    timePill.className = 'channel-stat-pill';
    timePill.textContent = formatDuration(entry.watchSeconds);
    stats.appendChild(timePill);
  }

  const actions = document.createElement('div');
  actions.className = 'channel-actions';

  const viewVideosLink = document.createElement('a');
  viewVideosLink.className = 'btn btn-sm';
  viewVideosLink.href = historyHref;
  viewVideosLink.textContent = 'View videos';
  actions.appendChild(viewVideosLink);

  if (safeChannelHref) {
    const openYouTubeLink = document.createElement('a');
    openYouTubeLink.className = 'btn btn-sm btn-ghost';
    openYouTubeLink.href = safeChannelHref;
    openYouTubeLink.target = '_blank';
    openYouTubeLink.rel = 'noopener noreferrer';
    openYouTubeLink.textContent = 'YouTube';
    actions.appendChild(openYouTubeLink);
  }

  card.append(top, stats, actions);
  return card;
};

const renderEmptyState = (container, text, sub) => {
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  empty.style.gridColumn = '1 / -1';
  const icon = document.createElement('div');
  icon.className = 'empty-icon';
  icon.textContent = '\uD83D\uDCFA';
  const title = document.createElement('div');
  title.className = 'empty-text';
  title.textContent = text;
  const subEl = document.createElement('div');
  subEl.className = 'empty-sub';
  subEl.textContent = sub;
  empty.append(icon, title, subEl);
  container.replaceChildren(empty);
};

const renderBatch = () => {
  const batch = filteredOtherChannels.slice(currentIndex, currentIndex + PAGE_SIZE);
  batch.forEach((entry) => {
    channelsContainer.appendChild(buildChannelCard(entry, false));
  });
  currentIndex += PAGE_SIZE;
  loadMoreBtn.classList.toggle('hidden', currentIndex >= filteredOtherChannels.length);
};

const applyFilters = (preserveCapacity = false) => {
  const capacity = preserveCapacity ? Math.max(PAGE_SIZE, currentIndex) : PAGE_SIZE;
  const scrollY = window.scrollY;
  const query = searchInput.value.toLowerCase().trim();
  const pinnedOnly = pinnedOnlyToggle.checked;
  const sortBy = sortSelect.value;

  const totalPinnedPresent = allChannels.filter((entry) => isChannelPinned(entry, pinnedKeys)).length;
  statChannelsEl.textContent = allChannels.length.toLocaleString();
  statPinnedEl.textContent = totalPinnedPresent.toLocaleString();

  const matching = query
    ? allChannels.filter((entry) => entry.channel.toLowerCase().includes(query))
    : allChannels;

  const pinnedMatches = sortChannels(
    matching.filter((entry) => isChannelPinned(entry, pinnedKeys)),
    sortBy
  );
  filteredOtherChannels = sortChannels(
    matching.filter((entry) => !isChannelPinned(entry, pinnedKeys)),
    sortBy
  );

  // Render pinned section
  if (pinnedMatches.length > 0) {
    pinnedSection.classList.remove('hidden');
    pinnedCountBadge.textContent = pinnedMatches.length.toLocaleString();
    pinnedContainer.replaceChildren(...pinnedMatches.map((entry) => buildChannelCard(entry, true)));
  } else {
    pinnedSection.classList.add('hidden');
    pinnedContainer.replaceChildren();
  }

  // Render all/other channels section
  if (pinnedOnly) {
    if (pinnedMatches.length > 0) {
      allSection.classList.add('hidden');
      channelsContainer.replaceChildren();
      loadMoreBtn.classList.add('hidden');
    } else {
      allSection.classList.remove('hidden');
      allHeader.classList.add('hidden');
      loadMoreBtn.classList.add('hidden');
      renderEmptyState(
        channelsContainer,
        query ? 'No matching pinned channels' : 'No pinned channels yet',
        query ? 'Try a different search term' : 'Click the star on any channel card to pin your favorites here'
      );
    }
    if (preserveCapacity) window.scrollTo(0, scrollY);
    return;
  }

  allSection.classList.remove('hidden');
  currentIndex = 0;
  channelsContainer.replaceChildren();

  if (pinnedMatches.length === 0 && filteredOtherChannels.length === 0) {
    allHeader.classList.add('hidden');
    loadMoreBtn.classList.add('hidden');
    renderEmptyState(
      channelsContainer,
      query ? 'No matching channels' : 'No channels tracked yet',
      query ? 'Try a different search term' : 'Watch YouTube videos to start building your channel directory'
    );
    return;
  }

  if (filteredOtherChannels.length === 0) {
    allHeader.classList.add('hidden');
    loadMoreBtn.classList.add('hidden');
    return;
  }

  if (pinnedMatches.length > 0) {
    allHeader.classList.remove('hidden');
    allHeading.textContent = 'Other Channels';
    allCountBadge.textContent = filteredOtherChannels.length.toLocaleString();
  } else {
    allHeader.classList.add('hidden');
  }

  do {
    renderBatch();
  } while (currentIndex < capacity && currentIndex < filteredOtherChannels.length);

  if (preserveCapacity) window.scrollTo(0, scrollY);
};

const loadChannels = () => {
  Promise.all([
    db_getAllVideos(),
    db_getAllWatchSessions(),
    new Promise((resolve) => chrome.storage.local.get({ pinnedChannels: [] }, resolve))
  ]).then(([videos, watchSessions, storage]) => {
    statVideosEl.textContent = videos.length.toLocaleString();
    pinnedKeys = Array.isArray(storage.pinnedChannels) ? storage.pinnedChannels : [];
    allChannels = aggregateChannels(videos, watchSessions);
    applyFilters();
  }).catch(console.error);
};

loadMoreBtn.onclick = renderBatch;

let searchTimeout;
searchInput.oninput = () => {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => applyFilters(), 200);
};

pinnedOnlyToggle.onchange = () => applyFilters();
sortSelect.onchange = () => applyFilters();

const applyStoredTheme = () => {
  chrome.storage.local.get({ youtubeTheme: '' }, (data) => {
    if (data.youtubeTheme) document.documentElement.dataset.theme = data.youtubeTheme;
  });
};
applyStoredTheme();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.youtubeTheme) {
    document.documentElement.dataset.theme = changes.youtubeTheme.newValue;
  }
  if (changes.pinnedChannels && Array.isArray(changes.pinnedChannels.newValue)) {
    pinnedKeys = changes.pinnedChannels.newValue;
    applyFilters(true);
  }
});

loadChannels();
