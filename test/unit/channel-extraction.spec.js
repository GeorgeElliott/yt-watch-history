'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const coreSource = fs.readFileSync('src/core/core.js', 'utf8');
const contentSource = fs.readFileSync('src/core/content.js', 'utf8');

const playerResponseBlock = contentSource.slice(
  contentSource.indexOf('const EXCLUDED_VIDEO_ANCESTOR_SELECTOR ='),
  contentSource.indexOf('const resumeVideo =')
);
const watchChannelBlock = contentSource.slice(
  contentSource.indexOf('const YOUTUBE_CHANNEL_PATH_RE ='),
  contentSource.indexOf('const _doSaveProgressInternal =')
);
const playlistCardBlock = contentSource.slice(
  contentSource.indexOf('const THUMBNAIL_RENDERERS ='),
  contentSource.indexOf('const clearThumbnailBadges =')
);
const rendererChannelBlock = contentSource.slice(
  contentSource.indexOf('const RENDERER_CHANNEL_LINK_SELECTORS ='),
  contentSource.indexOf('const toggleWatchedForVideo =')
);

// Minimal CSS-selector-capable DOM tree for deterministic Node unit tests.
class MockElement {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.children = [];
    this.parentElement = null;
    this._text = '';

    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') this._text = value;
      else this.attrs[key.toLowerCase()] = value === true ? '' : String(value);
    }

    for (const child of children) {
      if (typeof child === 'string') {
        this._text += child;
      } else if (child) {
        child.parentElement = this;
        this.children.push(child);
      }
    }
  }

  get id() { return this.attrs.id || ''; }
  get classList() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('');
  }

  getAttribute(name) {
    const key = name.toLowerCase();
    return key in this.attrs ? this.attrs[key] : null;
  }

  hasAttribute(name) {
    return name.toLowerCase() in this.attrs;
  }

  matches(selectorList) {
    return selectorList.split(',').some((sel) => matchesComplexSelector(this, sel.trim()));
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const results = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selectorList)) results.push(child);
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  cloneNode(deep = false) {
    const copyAttrs = { ...this.attrs };
    const copyChildren = deep ? this.children.map((child) => child.cloneNode(true)) : [];
    const copy = new MockElement(this.tagName.toLowerCase(), copyAttrs, copyChildren);
    copy._text = this._text;
    return copy;
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] || null;
  }
}

function matchesSimpleSelector(el, selector) {
  if (!selector) return false;
  let remaining = selector;

  const tagMatch = remaining.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    remaining = remaining.slice(tagMatch[0].length);
  }

  while (remaining.length > 0) {
    if (remaining.startsWith('#')) {
      const m = remaining.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      remaining = remaining.slice(m[0].length);
    } else if (remaining.startsWith('.')) {
      const m = remaining.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !el.classList.includes(m[1])) return false;
      remaining = remaining.slice(m[0].length);
    } else if (remaining.startsWith('[')) {
      const m = remaining.match(/^\[([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]*)")?\]/);
      if (!m) return false;
      const [, attr, op, val] = m;
      if (!el.hasAttribute(attr)) return false;
      const actual = el.getAttribute(attr);
      if (op === '=' && actual !== val) return false;
      if (op === '*=' && !actual.includes(val)) return false;
      remaining = remaining.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesComplexSelector(el, selector) {
  const parts = selector.split(/\s+/).filter(Boolean);
  if (!parts.length) return false;
  if (!matchesSimpleSelector(el, parts[parts.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchesSimpleSelector(cur, parts[i])) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

const el = (tag, attrs, children) => new MockElement(tag, attrs, children);

function loadExtractors(rootChildren, search = '?v=real-video&list=WL', title = 'Real Video - YouTube') {
  const documentRoot = el('html', {}, [el('body', {}, rootChildren)]);
  documentRoot.title = title;
  documentRoot.getElementById = (id) => documentRoot.querySelector(`#${id}`);
  const context = vm.createContext({
    URL,
    URLSearchParams,
    Number,
    parseInt,
    window: { location: { search } },
    document: documentRoot
  });
  return vm.runInContext(
    `${coreSource}\n${playerResponseBlock}\n${watchChannelBlock}\n${playlistCardBlock}\n${rendererChannelBlock}\n({ getChannelName, getChannelUrl, getChannelAvatar, getWatchChannelInfo, getWatchVideo, isWatchRootStale, getWatchTitle, getPlayerResponse, getVideoStreamState, hasExplicitTimestamp, isPlaylistCardRenderer, getRendererChannel, getRendererChannelUrl, getRendererChannelAvatar, THUMBNAIL_RENDERERS })`,
    context
  );
}

test('ignores hidden playlist browse header and extracts real video owner on Watch Later / curated playlists', () => {
  const dom = [
    el('ytd-page-manager', {}, [
      el('ytd-browse', { 'page-subtype': 'playlist', hidden: true }, [
        el('ytd-playlist-header-renderer', {}, [
          el('ytd-channel-name', { id: 'channel-name' }, [
            el('a', { href: '/@playlist-curator', text: 'Playlist Curator' })
          ])
        ])
      ]),
      el('ytd-watch-flexy', { 'video-id': 'real-video' }, [
        el('ytd-playlist-panel-renderer', { id: 'playlist' }, [
          el('div', { id: 'publisher-container' }, [
            el('ytd-channel-name', {}, [
              el('a', { href: '/@playlist-curator', text: 'Playlist Curator' })
            ])
          ])
        ]),
        el('ytd-watch-metadata', {}, [
          el('div', { id: 'owner' }, [
            el('ytd-video-owner-renderer', {}, [
              el('a', { href: '/@real-creator' }, [el('img', {})]),
              el('ytd-channel-name', { id: 'channel-name' }, [
                el('div', { id: 'text-container' }, [
                  el('yt-formatted-string', { id: 'text' }, [
                    el('a', { href: '/@real-creator', text: 'Real Video Creator' })
                  ])
                ]),
                el('tp-yt-paper-tooltip', { text: 'Real Video Creator' })
              ])
            ])
          ])
        ])
      ])
    ])
  ];

  const api = loadExtractors(dom, '?v=real-video&list=PL12345');
  assert.equal(api.getChannelName(), 'Real Video Creator');
  assert.equal(api.getChannelUrl(), 'https://www.youtube.com/@real-creator');
});

test('refuses stale watch-root owner DOM during SPA navigation between playlist videos', () => {
  const dom = [
    el('ytd-watch-flexy', { 'video-id': 'previous-video' }, [
      el('ytd-watch-metadata', {}, [
        el('div', { id: 'owner' }, [
          el('ytd-video-owner-renderer', {}, [
            el('ytd-channel-name', { id: 'channel-name' }, [
              el('a', { href: '/@previous-creator', text: 'Previous Creator' })
            ])
          ])
        ])
      ])
    ])
  ];

  const api = loadExtractors(dom, '?v=next-video&list=WL');
  assert.equal(api.getChannelName(), '');
  assert.equal(api.getChannelUrl(), '');
});

test('falls back to ytInitialPlayerResponse only when videoDetails.videoId matches current video', () => {
  const playerResponse = JSON.stringify({
    videoDetails: {
      videoId: 'real-video',
      author: 'Player Response Creator',
      channelId: 'UC1234567890'
    },
    microformat: {
      playerMicroformatRenderer: {
        ownerChannelName: 'Player Response Creator',
        ownerProfileUrl: 'http://www.youtube.com/@player-creator'
      }
    }
  });
  const dom = [
    el('script', { text: `var ytInitialPlayerResponse = ${playerResponse};` }),
    el('ytd-watch-flexy', { 'video-id': 'real-video' }, [
      el('ytd-playlist-panel-renderer', {}, [
        el('ytd-channel-name', {}, [el('a', { href: '/@curator', text: 'Curator' })])
      ])
    ])
  ];

  const matched = loadExtractors(dom, '?v=real-video&list=PL999');
  assert.equal(matched.getChannelName(), 'Player Response Creator');
  assert.equal(matched.getChannelUrl(), 'https://www.youtube.com/@player-creator');

  const mismatched = loadExtractors(dom, '?v=other-video&list=PL999');
  assert.equal(mismatched.getChannelName(), '');
  assert.equal(mismatched.getChannelUrl(), '');
});

test('ignores ItemList JSON-LD and only accepts VideoObject JSON-LD matching current videoId', () => {
  const itemListLd = JSON.stringify({
    '@type': 'ItemList',
    itemListElement: [{ item: { author: { name: 'Playlist Curator', url: 'https://www.youtube.com/@curator' } } }]
  });
  const videoObjectLd = JSON.stringify({
    '@type': 'VideoObject',
    embedUrl: 'https://www.youtube.com/embed/real-video',
    author: { name: 'LD Video Creator', url: 'https://www.youtube.com/@ld-creator' }
  });

  const dom = [
    el('script', { type: 'application/ld+json', text: itemListLd }),
    el('script', { type: 'application/ld+json', text: videoObjectLd }),
    el('ytd-watch-flexy', { 'video-id': 'real-video' }, [])
  ];

  const matched = loadExtractors(dom, '?v=real-video&list=PL123');
  assert.equal(matched.getChannelName(), 'LD Video Creator');
  assert.equal(matched.getChannelUrl(), 'https://www.youtube.com/@ld-creator');

  const mismatched = loadExtractors(dom, '?v=another-video&list=PL123');
  assert.equal(mismatched.getChannelName(), '');
  assert.equal(mismatched.getChannelUrl(), '');
});

test('supports ytd-watch-grid and avoids duplicating nested tooltip text', () => {
  const dom = [
    el('ytd-watch-grid', { 'video-id': 'grid-vid' }, [
      el('ytd-watch-metadata', {}, [
        el('div', { id: 'owner' }, [
          el('ytd-video-owner-renderer', {}, [
            el('a', { href: '/@grid-creator' }, []),
            el('ytd-channel-name', { id: 'channel-name' }, [
              el('div', { id: 'text-container' }, [
                el('yt-formatted-string', { id: 'text', text: 'Grid Creator' })
              ]),
              el('tp-yt-paper-tooltip', { text: 'Grid Creator' })
            ])
          ])
        ])
      ])
    ])
  ];

  const api = loadExtractors(dom, '?v=grid-vid&list=WL');
  assert.equal(api.getChannelName(), 'Grid Creator');
  assert.equal(api.getChannelUrl(), 'https://www.youtube.com/@grid-creator');
});

test('distinguishes playlist cards from individual playlist video rows and skips empty avatar links', () => {
  const playlistCard = el('yt-lockup-view-model', {}, [
    el('a', { href: '/watch?v=first-vid&list=PLcurated' }, [
      el('yt-collection-thumbnail-view-model', {})
    ]),
    el('a', { href: '/@playlist-curator', text: 'Playlist Curator' }),
    el('a', { href: '/playlist?list=PLcurated', text: 'View full playlist' })
  ]);

  const playlistVideoRow = el('ytd-playlist-video-renderer', {}, [
    el('a', { id: 'thumbnail', href: '/watch?v=vid-in-wl&list=WL&index=1' }, [
      el('ytd-thumbnail', {})
    ]),
    el('div', { id: 'byline-container' }, [
      el('ytd-channel-name', { id: 'channel-name' }, [
        el('a', { href: '/@real-uploader', text: 'Real Uploader' })
      ])
    ])
  ]);

  const lockupWithAvatarFirst = el('yt-lockup-view-model', {}, [
    el('a', { href: '/watch?v=home-vid' }, [el('yt-thumbnail-view-model', {})]),
    el('a', { href: '/@lockup-creator' }, [el('img', {})]),
    el('div', { class: 'yt-content-metadata-view-model__metadata-row' }, [
      el('a', { href: '/@lockup-creator', text: 'Lockup Creator' })
    ])
  ]);

  const api = loadExtractors([], '');
  assert.equal(api.THUMBNAIL_RENDERERS.includes('ytd-playlist-video-renderer'), true);
  assert.equal(api.THUMBNAIL_RENDERERS.includes('ytd-section-list-renderer'), false);
  assert.equal(api.THUMBNAIL_RENDERERS.includes('ytd-rich-shelf-renderer'), false);

  assert.equal(api.isPlaylistCardRenderer(playlistCard), true);
  assert.equal(api.isPlaylistCardRenderer(playlistVideoRow), false);
  assert.equal(api.isPlaylistCardRenderer(lockupWithAvatarFirst), false);

  assert.equal(api.getRendererChannel(playlistVideoRow), 'Real Uploader');
  assert.equal(api.getRendererChannelUrl(playlistVideoRow), 'https://www.youtube.com/@real-uploader');

  assert.equal(api.getRendererChannel(lockupWithAvatarFirst), 'Lockup Creator');
  assert.equal(api.getRendererChannelUrl(lockupWithAvatarFirst), 'https://www.youtube.com/@lockup-creator');
});

test('getPlayerResponse parses JSON with trailing script statements and getVideoStreamState ignores stale live responses', () => {
  const livePayload = JSON.stringify({
    videoDetails: { videoId: 'old-live-vid', isLiveContent: true, title: 'Old Stream', author: 'Streamer' },
    microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { isLiveNow: true } } }
  });
  const dom = [
    el('script', { text: `var ytInitialPlayerResponse = ${livePayload}; if (window.foo) { console.log({ ok: true }); }` }),
    el('div', { id: 'movie_player' }, [
      el('video', { class: 'html5-main-video' })
    ])
  ];

  const onLive = loadExtractors(dom, '?v=old-live-vid');
  assert.equal(onLive.getPlayerResponse().videoDetails.videoId, 'old-live-vid');
  assert.equal(onLive.getVideoStreamState('old-live-vid'), 'live');

  const onNormalAfterSpa = loadExtractors(dom, '?v=normal-vid');
  assert.equal(onNormalAfterSpa.getVideoStreamState('normal-vid'), 'normal');
});

test('getWatchVideo ignores hidden browse trailers, hover previews, and miniplayers', () => {
  const realVideo = el('video', { id: 'real-player-video', class: 'html5-main-video' });
  const dom = [
    el('ytd-browse', { hidden: true }, [
      el('ytd-channel-video-player-renderer', {}, [el('video', { id: 'trailer-video' })])
    ]),
    el('ytd-video-preview', {}, [el('video', { id: 'preview-video' })]),
    el('ytd-miniplayer', {}, [el('video', { id: 'mini-video' })]),
    el('ytd-watch-flexy', { 'video-id': 'real-video' }, [
      el('div', { id: 'movie_player' }, [realVideo])
    ])
  ];

  const api = loadExtractors(dom, '?v=real-video');
  assert.equal(api.getWatchVideo().id, 'real-player-video');
});

test('getWatchTitle prefers active watch heading, rejects bare YouTube title, and refuses stale SPA titles', () => {
  const dom = [
    el('ytd-watch-flexy', { 'video-id': 'real-video' }, [
      el('ytd-watch-metadata', {}, [
        el('h1', {}, [el('yt-formatted-string', { text: 'Real Watch Heading' })])
      ])
    ])
  ];

  const matched = loadExtractors(dom, '?v=real-video', 'YouTube');
  assert.equal(matched.getWatchTitle('real-video'), 'Real Watch Heading');

  const stale = loadExtractors(dom, '?v=next-video', 'Old Video - YouTube');
  assert.equal(stale.isWatchRootStale('next-video'), true);
  assert.equal(stale.getWatchTitle('next-video'), '');

  const bareTitle = loadExtractors([], '?v=bare-video', 'YouTube');
  assert.equal(bareTitle.getWatchTitle('bare-video'), '');
});

test('hasExplicitTimestamp detects non-zero t/start params and ignores zero or missing params', () => {
  assert.equal(loadExtractors([], '?v=demo&t=90s').hasExplicitTimestamp(), true);
  assert.equal(loadExtractors([], '?v=demo&t=1m30s').hasExplicitTimestamp(), true);
  assert.equal(loadExtractors([], '?v=demo&start=45').hasExplicitTimestamp(), true);
  assert.equal(loadExtractors([], '?v=demo&t=0s').hasExplicitTimestamp(), false);
  assert.equal(loadExtractors([], '?v=demo').hasExplicitTimestamp(), false);
});

test('ignores non-channel links in #upload-info and strips badge/tooltip text from raw ytd-channel-name', () => {
  const dom = [
    el('ytd-watch-flexy', { 'video-id': 'badge-vid' }, [
      el('ytd-watch-metadata', {}, [
        el('div', { id: 'owner' }, [
          el('ytd-video-owner-renderer', {}, [
            el('div', { id: 'upload-info' }, [
              el('a', { href: '/premium', text: 'Join' }),
              el('ytd-channel-name', { id: 'channel-name' }, [
                'Verified Creator',
                el('ytd-badge-supported-renderer', {}, [el('tp-yt-paper-tooltip', { text: 'Verified' })])
              ])
            ])
          ])
        ])
      ])
    ])
  ];

  const api = loadExtractors(dom, '?v=badge-vid');
  assert.equal(api.getChannelName(), 'Verified Creator');
});

test('extracts safe YouTube channel profile picture from watch owner container and rejects unsafe hosts', () => {
  const dom = [
    el('ytd-watch-flexy', { 'video-id': 'avatar-vid' }, [
      el('ytd-watch-metadata', {}, [
        el('div', { id: 'owner' }, [
          el('ytd-video-owner-renderer', {}, [
            el('div', { id: 'avatar' }, [
              el('img', { src: 'https://yt3.ggpht.com/creator-avatar=s88-c-k-c0x00ffffff-no-rj' })
            ]),
            el('ytd-channel-name', { id: 'channel-name' }, [
              el('a', { href: '/@avatar-creator', text: 'Avatar Creator' })
            ])
          ])
        ])
      ])
    ])
  ];

  const api = loadExtractors(dom, '?v=avatar-vid');
  assert.equal(api.getChannelName(), 'Avatar Creator');
  assert.equal(api.getChannelAvatar(), 'https://yt3.ggpht.com/creator-avatar=s88-c-k-c0x00ffffff-no-rj');

  const unsafeDom = [
    el('ytd-watch-flexy', { 'video-id': 'unsafe-vid' }, [
      el('ytd-watch-metadata', {}, [
        el('div', { id: 'owner' }, [
          el('ytd-video-owner-renderer', {}, [
            el('div', { id: 'avatar' }, [el('img', { src: 'https://evil.example/pic.jpg' })]),
            el('ytd-channel-name', { id: 'channel-name' }, [
              el('a', { href: '/@unsafe-creator', text: 'Unsafe Creator' })
            ])
          ])
        ])
      ])
    ])
  ];
  assert.equal(loadExtractors(unsafeDom, '?v=unsafe-vid').getChannelAvatar(), '');
});
