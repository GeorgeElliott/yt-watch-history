const container        = document.getElementById('history-container');
const searchInput      = document.getElementById('search-input');
const sortSelect       = document.getElementById('sort-select');
const hideWatchedToggle = document.getElementById('hide-watched-toggle');
const loadMoreBtn      = document.getElementById('load-more-btn');
const statTotal        = document.getElementById('stat-total');
const channelFilterChip = document.getElementById('channel-filter-chip');
const channelFilterLabel = document.getElementById('channel-filter-label');
const clearChannelFilterBtn = document.getElementById('clear-channel-filter');

const manifest = chrome.runtime.getManifest();
document.getElementById('version-number').textContent = manifest.version;

let allHistory     = [];
let filteredHistory = [];
let currentIndex   = 0;
let hideWatched    = false;
let activeChannelFilter = (new URLSearchParams(window.location.search).get('channel') || '').trim();
const PAGE_SIZE    = 24;

const syncChannelFilterUI = () => {
  if (!channelFilterChip || !channelFilterLabel) return;
  if (activeChannelFilter) {
    channelFilterLabel.textContent = `Channel: ${activeChannelFilter}`;
    channelFilterChip.classList.remove('hidden');
  } else {
    channelFilterChip.classList.add('hidden');
    channelFilterLabel.textContent = '';
  }
};
syncChannelFilterUI();

const showToast = (message) => {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
};

const formatTime = (seconds) => {
  const roundedSeconds = Math.max(0, Math.round(seconds || 0));
  const m = Math.floor(roundedSeconds / 60);
  const s = roundedSeconds % 60;
  return `${m}m ${s}s`;
};

const applyFilters = (preserveCapacity = false) => {
  const capacity = preserveCapacity ? Math.max(PAGE_SIZE, currentIndex) : PAGE_SIZE;
  const scrollY = window.scrollY;
  const rawQuery = searchInput.value;
  const query = rawQuery.toLowerCase().trim();
  const sort = sortSelect.value;
  let extractedId;

  const normalizedChannelFilter = activeChannelFilter.toLowerCase();

  filteredHistory = allHistory.filter(v => {
    if (hideWatched && v.watched) return false;
    if (normalizedChannelFilter && String(v.channel || '').trim().toLowerCase() !== normalizedChannelFilter) {
      return false;
    }
    if (!query) return true;
    if (v.title.toLowerCase().includes(query)) return true;
    if (v.channel && v.channel.toLowerCase().includes(query)) return true;

    const videoId = String(v.videoId || '').toLowerCase();
    if (videoId.includes(query)) return true;
    if (extractedId === undefined) {
      extractedId = extractYoutubeVideoId(rawQuery);
    }

    return matchesHistorySearchByVideoId(v, query, extractedId);
  });

  if (sort === 'oldest') {
    filteredHistory.sort((a, b) => a.timestamp - b.timestamp);
  } else if (sort === 'title') {
    filteredHistory.sort((a, b) => a.title.localeCompare(b.title));
  } else {
    filteredHistory.sort((a, b) => b.timestamp - a.timestamp);
  }

  currentIndex = 0;
  container.replaceChildren();
  do { renderBatch(); } while (currentIndex < capacity && currentIndex < filteredHistory.length);
  if (preserveCapacity) window.scrollTo(0, scrollY);
};

const renderBatch = () => {
  const batch = filteredHistory.slice(currentIndex, currentIndex + PAGE_SIZE);

  if (currentIndex === 0 && batch.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.style.gridColumn = '1 / -1';
    const icon = document.createElement('div');
    icon.className = 'empty-icon';
    icon.textContent = '\uD83D\uDCFA';
    const text = document.createElement('div');
    text.className = 'empty-text';
    text.textContent = (searchInput.value || activeChannelFilter) ? 'No matching videos' : 'No history saved yet';
    const sub = document.createElement('div');
    sub.className = 'empty-sub';
    sub.textContent = (searchInput.value || activeChannelFilter) ? 'Try a different search or filter' : 'Watch YouTube videos to start tracking';
    empty.appendChild(icon);
    empty.appendChild(text);
    empty.appendChild(sub);
    container.replaceChildren(empty);
    loadMoreBtn.classList.add('hidden');
    return;
  }

  batch.forEach(video => {
    const url = getVideoUrl(video);
    const thumbUrl = getVideoThumbnailUrl(video.videoId);
    const date = new Date(video.timestamp).toLocaleDateString();
    const liveTime = `${formatTime(video.time)} watched`;
    const timeBadge = video.live
      ? `\u{1F534} Livestream \u2022 ${liveTime}`
      : video.liveReplay
        ? `\u{1F504} Livestream \u2022 ${liveTime}`
        : video.watched
          ? '\u2713 Watched'
          : formatTime(video.time);

    const card = document.createElement('div');
    card.className = 'video-card';

    const menuWrap = document.createElement('div');
    menuWrap.className = 'card-menu-wrap';
    const menuBtn = document.createElement('button');
    menuBtn.className = 'card-menu-btn';
    menuBtn.title = 'More actions';
    menuBtn.textContent = '\u22EE';
    menuBtn.onclick = (e) => {
      e.stopPropagation();
      document.querySelectorAll('.card-menu.open').forEach(m => m.classList.remove('open'));
      cardMenu.classList.toggle('open');
    };
    const cardMenu = document.createElement('div');
    cardMenu.className = 'card-menu';

    const watchedItem = document.createElement('button');
    watchedItem.className = 'card-menu-item';
    watchedItem.textContent = video.watched ? '\u21A9 Reset progress' : '\u2713 Mark as watched';
    watchedItem.onclick = () => {
      chrome.storage.local.get({ watchedThreshold: 95 }, ({ watchedThreshold }) => {
        db_toggleWatched(video.videoId, watchedThreshold).then(({ video: entry }) => {
          showToast(entry.watched ? 'Marked as watched' : 'Progress reset');
          loadHistory(true);
        }).catch(console.error);
      });
    };

    const copyItem = document.createElement('button');
    copyItem.className = 'card-menu-item';
    copyItem.textContent = '\uD83D\uDD17 Copy link';
    copyItem.onclick = () => {
      navigator.clipboard.writeText(`https://www.youtube.com/watch?v=${video.videoId}`);
      cardMenu.classList.remove('open');
      showToast('Link copied');
    };

    const removeItem = document.createElement('button');
    removeItem.className = 'card-menu-item danger';
    removeItem.textContent = '\uD83D\uDDD1 Remove from history';
    removeItem.onclick = () => {
      db_deleteVideo(video.videoId).then(() => {
        showToast('Video removed');
        loadHistory(true);
      }).catch(console.error);
    };

    cardMenu.appendChild(watchedItem);
    cardMenu.appendChild(copyItem);
    cardMenu.appendChild(removeItem);
    menuWrap.appendChild(menuBtn);
    menuWrap.appendChild(cardMenu);

    const thumbLink      = document.createElement('a');
    thumbLink.href        = url;
    thumbLink.target      = '_blank';
    thumbLink.rel         = 'noopener noreferrer';
    thumbLink.className   = 'thumb-link';
    const thumbImg        = document.createElement('img');
    thumbImg.src          = thumbUrl;
    thumbImg.className    = 'thumb-img';
    thumbImg.alt          = '';
    const timeBadgeEl = document.createElement('span');
    timeBadgeEl.className = video.watched ? 'time-badge watched-badge' : 'time-badge';
    timeBadgeEl.textContent = timeBadge;
    thumbLink.appendChild(thumbImg);
    thumbLink.appendChild(timeBadgeEl);

    const body = document.createElement('div');
    body.className = 'card-body';
    const titleLink = document.createElement('a');
    titleLink.href = url;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    titleLink.className = 'card-title';
    titleLink.textContent = video.title;
    body.appendChild(titleLink);
    if (video.channel) {
      const channelLink = document.createElement('a');
      channelLink.href = video.channelUrl || '#';
      channelLink.target = '_blank';
      channelLink.rel = 'noopener noreferrer';
      channelLink.className = 'card-channel';
      channelLink.textContent = video.channel;
      body.appendChild(channelLink);
    }
    const metaDiv = document.createElement('div');
    metaDiv.className = 'card-meta';
    metaDiv.textContent = `${date} ${date ? '•' : ''} ${timeBadge}`;
    body.appendChild(metaDiv);

    card.appendChild(menuWrap);
    card.appendChild(thumbLink);
    card.appendChild(body);
    container.appendChild(card);
  });

  currentIndex += PAGE_SIZE;
  loadMoreBtn.classList.toggle('hidden', currentIndex >= filteredHistory.length);
};

const loadHistory = (preserveCapacity = false) => {
  // Fetch all records from IndexedDB for client-side filtering/sorting.
  // db_getAllVideos() returns them newest-first; applyFilters() may re-sort.
  db_getAllVideos().then((videos) => {
    allHistory = videos;
    statTotal.textContent = videos.length.toLocaleString();

    // On the very first load, apply the user's "hide watched" default.
    if (!loadHistory._initialized) {
      chrome.storage.local.get({ hideWatchedDefault: false }, (prefs) => {
        hideWatched = prefs.hideWatchedDefault;
        hideWatchedToggle.checked = hideWatched;
        loadHistory._initialized = true;
        applyFilters();
      });
    } else {
      applyFilters(preserveCapacity);
    }
  }).catch(console.error);
};

// Event listeners
loadMoreBtn.onclick = renderBatch;

let searchTimeout;
searchInput.oninput = () => {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => applyFilters(), 300);
};

sortSelect.onchange = () => applyFilters();

hideWatchedToggle.onchange = () => {
  hideWatched = hideWatchedToggle.checked;
  applyFilters();
};

if (clearChannelFilterBtn) {
  clearChannelFilterBtn.onclick = () => {
    activeChannelFilter = '';
    syncChannelFilterUI();
    const url = new URL(window.location.href);
    url.searchParams.delete('channel');
    window.history.replaceState({}, '', url);
    applyFilters();
  };
}

// Close menus on outside click
document.addEventListener('click', () => {
  document.querySelectorAll('.card-menu.open').forEach(m => m.classList.remove('open'));
});

document.getElementById('clear-all').onclick = () => {
  if (confirm('Permanently delete your entire local history?')) {
    db_clearAllVideos().then(() => {
      // Keep the videoCount in sync so the popup stat updates promptly.
      chrome.storage.local.set({ videoCount: 0 });
      showToast('History cleared');
      loadHistory();
    }).catch(console.error);
  }
};

const applyStoredTheme = () => {
  chrome.storage.local.get({ youtubeTheme: '' }, (data) => {
    if (data.youtubeTheme) document.documentElement.dataset.theme = data.youtubeTheme;
  });
};
applyStoredTheme();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.youtubeTheme) {
    document.documentElement.dataset.theme = changes.youtubeTheme.newValue;
  }
});

// db.js must be loaded before history.js (see history.html <script> tags).
loadHistory();