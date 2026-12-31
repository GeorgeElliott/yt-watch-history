'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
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
  sortChannels,
  toggleWatchedState
} = require('../../src/core/core.js');

test('default settings preserve every extension preference', () => {
  assert.equal(DEFAULT_SETTINGS.watchedThreshold, 95);
  assert.equal(DEFAULT_SETTINGS.firstTimeSetupComplete, false);
  assert.equal(DEFAULT_SETTINGS.ghostModeActive, false);
});

test('watch count treats legacy watched records as one completion', () => {
  assert.equal(getWatchCount({ watched: true }), 1);
  assert.equal(getWatchCount({ watched: false }), 0);
  assert.equal(getWatchCount({ watched: true, watchCount: 4 }), 4);
});

test('video URL resumes only unfinished standard videos', () => {
  assert.equal(
    getVideoUrl({ videoId: 'abc 123', time: 42, watched: false }),
    'https://www.youtube.com/watch?v=abc%20123&t=42s'
  );
  assert.equal(
    getVideoUrl({ videoId: 'abc', time: 42, watched: true }),
    'https://www.youtube.com/watch?v=abc'
  );
  assert.equal(formatDuration(3725), '1h 2m');
  assert.equal(getVideoProgress({ time: 25, duration: 100 }), 0.25);
  assert.equal(
    getVideoThumbnailUrl('abc 123'),
    'https://i.ytimg.com/vi/abc%20123/mqdefault.jpg'
  );
  assert.equal(
    getVideoUrl({ videoId: 'live', time: 42, watched: false, live: true }),
    'https://www.youtube.com/watch?v=live'
  );
  assert.equal(getVideoProgress({ time: 20, duration: 0 }), 0);
});

test('manual marking credits an initial completion and preserves position and viewing date', () => {
  const { video, creditedWatch } = toggleWatchedState(
    { videoId: 'video', watched: false, time: 12, duration: 100, timestamp: 1000 },
    95,
    null,
    1234
  );

  assert.equal(video.watched, true);
  assert.equal(video.watchCount, 1);
  assert.equal(video.time, 12);
  assert.equal(video.timestamp, 1000);
  assert.equal(video.manualCompletedAt, 1234);
  assert.equal(creditedWatch, true);
  assert.equal(getLegacyWatchSeconds(video), 12);
});

test('toggling resets progress without credit when below threshold', () => {
  const marked = toggleWatchedState(
    { videoId: 'video', watched: false, time: 94, duration: 100, watchCount: 2, timestamp: 987 },
    95,
    null,
    1234
  );
  const reset = toggleWatchedState(marked.video, 95, null, 1235);

  assert.equal(marked.creditedWatch, false);
  assert.equal(marked.video.watchCount, 2);
  assert.equal(reset.video.watched, false);
  assert.equal(reset.video.time, 0);
  assert.equal(reset.video.watchCount, 2);
  assert.equal(reset.video.timestamp, 987);
});

test('toggle creates a record from supplied feed metadata', () => {
  const { video, creditedWatch } = toggleWatchedState(null, 95, {
    videoId: 'new-video',
    title: 'Example',
    channel: 'Creator'
  }, 1234);

  assert.equal(video.videoId, 'new-video');
  assert.equal(video.title, 'Example');
  assert.equal(video.timestamp, 1234);
  assert.equal(video.watched, true);
  assert.equal(video.watchCount, 1);
  assert.equal(video.manualCompletion, true);
  assert.equal(creditedWatch, true);
});

test('toggling a previously watched legacy record resets without changing its count', () => {
  const { video, creditedWatch } = toggleWatchedState(
    { videoId: 'legacy', watched: true, time: 100, duration: 100 },
    95,
    null,
    1234
  );

  assert.equal(video.watched, false);
  assert.equal(video.time, 0);
  assert.equal(video.watchCount, 1);
  assert.equal(creditedWatch, false);
});

test('extractYoutubeVideoId parses common YouTube URL forms', () => {
  assert.equal(
    extractYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    'dQw4w9WgXcQ'
  );
  assert.equal(
    extractYoutubeVideoId('youtube.com/watch?v=dQw4w9WgXcQ&t=42s'),
    'dQw4w9WgXcQ'
  );
  assert.equal(extractYoutubeVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(
    extractYoutubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'),
    'dQw4w9WgXcQ'
  );
  assert.equal(
    extractYoutubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'),
    'dQw4w9WgXcQ'
  );
  assert.equal(
    extractYoutubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ'),
    'dQw4w9WgXcQ'
  );
  assert.equal(extractYoutubeVideoId('https://example.com/watch?v=dQw4w9WgXcQ'), '');
  assert.equal(extractYoutubeVideoId('plain search text'), '');
  assert.equal(extractYoutubeVideoId(''), '');
});

test('matchesHistorySearchByVideoId matches video id and YouTube URLs', () => {
  const video = {
    videoId: 'history-middle',
    title: 'Middle video',
    channel: 'Test Channel'
  };

  assert.equal(matchesHistorySearchByVideoId(video, '', ''), false);
  assert.equal(matchesHistorySearchByVideoId(video, 'Middle video', ''), false);
  assert.equal(matchesHistorySearchByVideoId(video, 'TEST CHANNEL', ''), false);
  assert.equal(matchesHistorySearchByVideoId(video, 'middle', ''), true);
  assert.equal(matchesHistorySearchByVideoId(video, 'history-mid', ''), true);
  assert.equal(matchesHistorySearchByVideoId(video, 'history-middle', ''), true);

  const watchUrl = 'https://www.youtube.com/watch?v=history-middle';
  assert.equal(
    matchesHistorySearchByVideoId(video, watchUrl, extractYoutubeVideoId(watchUrl)),
    true
  );
  const shortUrl = 'youtu.be/history-middle';
  assert.equal(
    matchesHistorySearchByVideoId(video, shortUrl, extractYoutubeVideoId(shortUrl)),
    true
  );
  assert.equal(matchesHistorySearchByVideoId(video, 'missing', ''), false);
  const otherUrl = 'https://www.youtube.com/watch?v=other-id';
  assert.equal(
    matchesHistorySearchByVideoId(video, otherUrl, extractYoutubeVideoId(otherUrl)),
    false
  );
});

test('manual mark and reset cycles never add repeat completions or estimated watch time', () => {
  const initial = { videoId: 'cycle', watched: false, watchCount: 0, time: 20, duration: 100, timestamp: 1000 };
  const marked = toggleWatchedState(initial, 95, null, 2000);
  const reset = toggleWatchedState(marked.video, 95, null, 3000);
  const again = toggleWatchedState(reset.video, 95, null, 4000);
  assert.equal(marked.creditedWatch, true);
  assert.equal(again.creditedWatch, false);
  assert.equal(again.video.watchCount, 1);
  assert.equal(again.video.timestamp, 1000);
  assert.equal(getLegacyWatchSeconds({ ...again.video, watchCount: 2, time: 50 }), 50);
});

test('a manual credit after a legacy reset does not inflate fallback time', () => {
  const existing = { watched: false, watchCount: 0, time: 0, duration: 100,
    legacyWatchSeconds: 30, legacyWatchCount: 0, timestamp: 1000 };
  const marked = toggleWatchedState(existing, 95, null, 2000);
  assert.equal(getLegacyWatchSeconds(marked.video), 30);
  assert.equal(getLegacyWatchSeconds({ ...marked.video, watchCount: 2, time: 40 }), 70);
});


test('first manual completion is independent of the playback threshold', () => {
  for (const threshold of [1, 95, 100]) {
    const result = toggleWatchedState({ watched: false, watchCount: 0, time: 0, duration: 100, timestamp: 10 }, threshold, null, 20);
    assert.equal(result.video.watchCount, 1);
    assert.equal(result.creditedWatch, true);
    assert.equal(getLegacyWatchSeconds(result.video), 0);
  }
});

test('isSafeChannelAvatarUrl only permits HTTPS YouTube avatar hosts', () => {
  assert.equal(isSafeChannelAvatarUrl('https://yt3.ggpht.com/abc=s88-c-k-c0x00ffffff-no-rj'), true);
  assert.equal(isSafeChannelAvatarUrl('https://yt3.googleusercontent.com/xyz=s176'), true);
  assert.equal(isSafeChannelAvatarUrl('http://yt3.ggpht.com/abc'), false);
  assert.equal(isSafeChannelAvatarUrl('https://evil.example/avatar.png'), false);
  assert.equal(isSafeChannelAvatarUrl('javascript:alert(1)'), false);
  assert.equal(isSafeChannelUrl('https://www.youtube.com/@demo'), true);
});

test('aggregateChannels merges name-only and URL-backed records, prefers newest avatar, and sorts by unique videos', () => {
  const videos = [
    {
      videoId: 'v1', title: 'Alpha 1', channel: 'Alpha Creator', channelUrl: 'https://www.youtube.com/@alpha',
      channelAvatar: 'https://yt3.ggpht.com/alpha-pic=s88', time: 100, duration: 100, watched: true, watchCount: 1, timestamp: 3000
    },
    {
      videoId: 'v2', title: 'Alpha 2', channel: 'Alpha Creator', channelUrl: '',
      time: 50, duration: 100, watched: false, watchCount: 0, timestamp: 1000
    },
    {
      videoId: 'v3', title: 'Beta 1', channel: 'Beta Creator', channelUrl: 'https://www.youtube.com/@beta',
      time: 100, duration: 100, watched: true, watchCount: 5, timestamp: 4000
    },
    {
      videoId: 'v4', title: 'No Channel', channel: '', channelUrl: '', time: 10, duration: 50, watched: false, timestamp: 5000
    }
  ];
  const sessions = [
    { videoId: 'v1', watchedAt: 3000, seconds: 120, streamType: 'normal' },
    { videoId: 'v3', watchedAt: 4000, seconds: 600, streamType: 'normal' }
  ];

  const channels = aggregateChannels(videos, sessions);
  assert.equal(channels.length, 2);

  const byVideos = sortChannels(channels, 'videos');
  assert.equal(byVideos[0].channel, 'Alpha Creator');
  assert.equal(byVideos[0].videoCount, 2);
  assert.equal(byVideos[0].totalWatches, 1);
  assert.equal(byVideos[0].channelUrl, 'https://www.youtube.com/@alpha');
  assert.equal(byVideos[0].channelAvatar, 'https://yt3.ggpht.com/alpha-pic=s88');
  assert.equal(byVideos[0].latestVideoId, 'v1');
  assert.equal(byVideos[0].watchSeconds, 170);

  const byWatches = sortChannels(channels, 'watches');
  assert.equal(byWatches[0].channel, 'Beta Creator');
  assert.equal(byWatches[0].totalWatches, 5);
  assert.equal(byWatches[0].channelAvatar, '');
  assert.equal(byWatches[0].latestVideoId, 'v3');

  const byTime = sortChannels(channels, 'time');
  assert.equal(byTime[0].channel, 'Beta Creator');

  // Pinning matches both canonical urlKey and legacy nameKey.
  assert.equal(isChannelPinned(byVideos[0], ['url:@alpha']), true);
  assert.equal(isChannelPinned(byVideos[0], ['name:alpha creator']), true);
  assert.equal(isChannelPinned(byVideos[0], ['url:@beta']), false);
});

test('getContactEmail decodes the obfuscated contact address without storing it in plaintext', () => {
  const email = getContactEmail();
  assert.match(email, /^[^@\s]+@gmail\.com$/);
  const filesToCheck = [
    ...fs.readdirSync('src').filter((f) => /\.(html|js)$/.test(f)).map((f) => path.join('src', f)),
    ...fs.readdirSync(path.join('src', 'core')).filter((f) => /\.js$/.test(f)).map((f) => path.join('src', 'core', f)),
    path.join('website', 'js', 'main.js'),
    path.join('website', 'index.html')
  ];
  for (const file of filesToCheck) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(content.includes(email), false, `Plaintext contact email found in ${file}`);
  }
});
