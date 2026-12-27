'use strict';

const { test, expect } = require('@playwright/test');
const { launchExtension, seedVideo } = require('../../helpers/extension.js');

const youtubeFeed = '<!doctype html><html><body><ytd-video-renderer><a id="thumbnail" href="/watch?v=feed-video"><ytd-thumbnail></ytd-thumbnail></a></ytd-video-renderer><ytd-rich-item-renderer id="short-item"><a id="thumbnail" href="/shorts/short-video"><ytd-thumbnail-view-model></ytd-thumbnail-view-model></a></ytd-rich-item-renderer></body></html>';

const mockYouTube = async (context) => {
  await context.route('https://www.youtube.com/**', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: youtubeFeed
  }));
};

test('YouTube feed adds resume badge and hides Shorts when configured', async () => {
  const extension = await launchExtension();

  try {
    const optionsPage = await extension.context.newPage();
    await optionsPage.goto(`chrome-extension://${extension.extensionId}/options.html`);
    const hideShortsToggle = optionsPage.locator('#hide-shorts-toggle');
    if (!(await hideShortsToggle.isChecked())) {
      await optionsPage.locator('label.toggle', { has: hideShortsToggle }).click();
    }
    await expect(hideShortsToggle).toBeChecked();

    const youtubePage = await extension.context.newPage();
    await seedVideo(optionsPage, {
      videoId: 'feed-video', title: 'Feed video', time: 20, duration: 100, watched: false
    });
    await mockYouTube(extension.context);
    await youtubePage.goto('https://www.youtube.com/feed/subscriptions');

    await expect(youtubePage.locator('#short-item')).toHaveCSS('display', 'none');
    await expect(youtubePage.locator('.ytwh-resume-badge')).toHaveText(/Resume/);
    await expect(youtubePage.locator('.ytwh-watch-menu-btn')).toBeVisible();
  } finally {
    await extension.close();
  }
});
// A silent, synthetic WAV keeps this test independent of YouTube and user data.
test('ghost mode blocks automatic recording and resumes after disabling', async () => {
  test.setTimeout(60000);
  const extension = await launchExtension();
  try {
    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options.html`);
    await seedVideo(options, { videoId: 'existing-demo', title: 'Existing demo', timestamp: 1700000000000 });
    await seedVideo(options, { videoId: 'ghost-demo', title: 'Ghost demo', time: 1, duration: 3, timestamp: 1600000000000 });
    await options.evaluate(() => chrome.storage.local.set({ ghostModeActive: true }));
    const before = await options.evaluate(() => db_getBackupData());
    const samples = 8000 * 3;
    const wav = Buffer.alloc(44 + samples);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36);
    wav.writeUInt32LE(samples, 40); wav.fill(128, 44);
    const body = `<html><head><title>Demo - YouTube</title></head><body><video muted src="data:audio/wav;base64,${wav.toString('base64')}"></video></body></html>`;
    await extension.context.route('https://www.youtube.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body }));
    const page = await extension.context.newPage();
    await page.goto('https://www.youtube.com/watch?v=ghost-demo');
    await page.waitForTimeout(2000);
    await page.locator('video').evaluate(async video => { await video.play(); });
    await page.waitForTimeout(2200);
    await page.locator('video').evaluate(video => { video.pause(); video.dispatchEvent(new Event('ended')); });
    await page.waitForTimeout(500);
    expect(await options.evaluate(() => db_getBackupData())).toEqual(before);
    await options.evaluate(() => chrome.storage.local.set({ ghostModeActive: false }));
    await page.waitForTimeout(300);
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
    await page.waitForTimeout(300);
    expect(await options.evaluate(() => db_getBackupData())).toEqual(before);
    await page.locator('video').evaluate(async video => { video.currentTime = 0; await video.play(); });
    await page.waitForTimeout(1400);
    await page.locator('video').evaluate(video => { video.currentTime = 2.99; video.dispatchEvent(new Event('ended')); });
    await expect.poll(() => options.evaluate(() => db_getVideoById('ghost-demo'))).toMatchObject({ watched: true });
    const after = await options.evaluate(() => db_getBackupData());
    expect(after.watchEvents.filter(event => event.videoId === 'ghost-demo')).toHaveLength(1);
    expect(after.watchSessions.filter(session => session.videoId === 'ghost-demo')
      .reduce((sum, session) => sum + session.seconds, 0)).toBeLessThanOrEqual(2);
    expect(after.videos.find(video => video.videoId === 'existing-demo'))
      .toEqual(before.videos.find(video => video.videoId === 'existing-demo'));
  } finally {
    await extension.close();
  }
});

test('thumbnail action creates an unseen video without recording a viewing', async () => {
  const extension = await launchExtension();
  try {
    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options.html`);
    await mockYouTube(extension.context);
    const page = await extension.context.newPage();
    await page.goto('https://www.youtube.com/feed/subscriptions');
    const renderer = page.locator('ytd-video-renderer');
    await renderer.locator('.ytwh-watch-menu-btn').click();
    const start = Date.now();
    await renderer.locator('.ytwh-watch-menu-item').click();
    await expect.poll(() => options.evaluate(() => db_getVideoById('feed-video'))).toMatchObject({ watched: true, watchCount: 1, time: 0, manualCompletion: true });
    const video = await options.evaluate(() => db_getVideoById('feed-video'));
    expect(video.manualOnly).toBe(true);
    expect(video.timestamp).toBeGreaterThanOrEqual(start);
    expect(video.timestamp).toBeLessThanOrEqual(Date.now());
    expect(await options.evaluate(() => db_getAllWatchEvents())).toMatchObject([{ videoId: 'feed-video', manual: true, watchedAt: video.manualCompletedAt }]);
    expect(await options.evaluate(() => db_getAllWatchSessions())).toHaveLength(0);
    const timeline = await extension.context.newPage();
    await timeline.goto(`chrome-extension://${extension.extensionId}/timeline.html`);
    await expect(timeline.locator('.empty-state')).toBeVisible();
  } finally {
    await extension.close();
  }
});

test('playlist watch page records the real video creator instead of the playlist creator', async () => {
  test.setTimeout(60000);
  const extension = await launchExtension();
  try {
    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options.html`);

    const samples = 8000 * 3;
    const wav = Buffer.alloc(44 + samples);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36);
    wav.writeUInt32LE(samples, 40); wav.fill(128, 44);

    const body = `<!doctype html><html><head><title>Playlist Video - YouTube</title></head><body>
      <ytd-page-manager>
        <ytd-browse page-subtype="playlist" hidden>
          <ytd-playlist-header-renderer>
            <ytd-channel-name id="channel-name"><a href="/@playlist-curator">Playlist Curator</a></ytd-channel-name>
          </ytd-playlist-header-renderer>
        </ytd-browse>
        <ytd-watch-flexy video-id="playlist-vid">
          <div id="secondary">
            <ytd-playlist-panel-renderer id="playlist">
              <div id="publisher-container">
                <ytd-channel-name><a href="/@playlist-curator">Playlist Curator</a></ytd-channel-name>
              </div>
            </ytd-playlist-panel-renderer>
          </div>
          <div id="primary">
            <video muted src="data:audio/wav;base64,${wav.toString('base64')}"></video>
            <ytd-watch-metadata>
              <div id="owner">
                <ytd-video-owner-renderer>
                  <a href="/@real-video-creator"></a>
                  <ytd-channel-name id="channel-name">
                    <div id="text-container"><yt-formatted-string id="text"><a href="/@real-video-creator">Real Video Creator</a></yt-formatted-string></div>
                  </ytd-channel-name>
                </ytd-video-owner-renderer>
              </div>
            </ytd-watch-metadata>
          </div>
        </ytd-watch-flexy>
      </ytd-page-manager>
    </body></html>`;

    await extension.context.route('https://www.youtube.com/**', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body
    }));

    const page = await extension.context.newPage();
    await page.goto('https://www.youtube.com/watch?v=playlist-vid&list=WL');
    await page.waitForTimeout(2000);
    await page.locator('video').evaluate(async (video) => {
      await video.play();
      video.currentTime = 2.99;
      video.dispatchEvent(new Event('ended'));
    });

    await expect.poll(() => options.evaluate(() => db_getVideoById('playlist-vid'))).toMatchObject({
      videoId: 'playlist-vid',
      title: 'Playlist Video',
      channel: 'Real Video Creator',
      channelUrl: 'https://www.youtube.com/@real-video-creator',
      watched: true
    });
  } finally {
    await extension.close();
  }
});

test('playlist pages tag individual video rows with real creators and skip playlist cards', async () => {
  const extension = await launchExtension();
  try {
    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options.html`);

    const playlistPageHtml = `<!doctype html><html><body>
      <ytd-browse page-subtype="playlist">
        <ytd-playlist-header-renderer>
          <ytd-channel-name id="channel-name"><a href="/@watch-later-owner">Watch Later Owner</a></ytd-channel-name>
        </ytd-playlist-header-renderer>
        <ytd-section-list-renderer>
          <ytd-playlist-video-renderer id="wl-video-row">
            <a id="thumbnail" href="/watch?v=wl-real-video&list=WL&index=1"><ytd-thumbnail style="display:block;width:160px;height:90px;"></ytd-thumbnail></a>
            <a id="video-title" href="/watch?v=wl-real-video&list=WL&index=1" title="Real WL Video">Real WL Video</a>
            <div id="byline-container">
              <ytd-channel-name id="channel-name"><a href="/@real-wl-creator">Real WL Creator</a></ytd-channel-name>
            </div>
          </ytd-playlist-video-renderer>
          <yt-lockup-view-model id="curated-playlist-card">
            <a href="/watch?v=playlist-first-vid&list=PLcurated"><yt-collection-thumbnail-view-model style="display:block;width:160px;height:90px;"></yt-collection-thumbnail-view-model></a>
            <a href="/@curated-owner">Curated Owner</a>
            <a href="/playlist?list=PLcurated">View full playlist</a>
          </yt-lockup-view-model>
        </ytd-section-list-renderer>
      </ytd-browse>
    </body></html>`;

    await extension.context.route('https://www.youtube.com/**', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: playlistPageHtml
    }));

    const page = await extension.context.newPage();
    await page.goto('https://www.youtube.com/playlist?list=WL');

    const row = page.locator('#wl-video-row');
    await expect(row.locator('.ytwh-watch-menu-btn')).toBeVisible();
    await expect(page.locator('#curated-playlist-card .ytwh-watch-menu-btn')).toHaveCount(0);

    await row.locator('.ytwh-watch-menu-btn').click();
    await row.locator('.ytwh-watch-menu-item').click();

    await expect.poll(() => options.evaluate(() => db_getVideoById('wl-real-video'))).toMatchObject({
      videoId: 'wl-real-video',
      title: 'Real WL Video',
      channel: 'Real WL Creator',
      channelUrl: 'https://www.youtube.com/@real-wl-creator',
      watched: true
    });
  } finally {
    await extension.close();
  }
});

test('normal video after stale live response ignores hidden trailer video and popstate never corrupts target video', async () => {
  test.setTimeout(60000);
  const extension = await launchExtension();
  try {
    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options.html`);
    await seedVideo(options, {
      videoId: 'back-target-vid',
      title: 'Original Target Title',
      channel: 'Target Creator',
      time: 15,
      duration: 200,
      watched: false
    });

    const samples = 8000 * 3;
    const wav = Buffer.alloc(44 + samples);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36);
    wav.writeUInt32LE(samples, 40); wav.fill(128, 44);
    const audioUrl = `data:audio/wav;base64,${wav.toString('base64')}`;

    const staleLivePayload = JSON.stringify({
      videoDetails: { videoId: 'old-live-stream', isLiveContent: true, title: 'Old Live Stream', author: 'Live Host' },
      microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { isLiveNow: true } } }
    });

    const body = `<!doctype html><html><head><title>YouTube</title>
      <script>var ytInitialPlayerResponse = ${staleLivePayload}; if (false) { ({ a: 1 }); }</script>
      </head><body>
      <ytd-page-manager>
        <ytd-browse hidden>
          <ytd-channel-video-player-renderer>
            <video id="hidden-trailer" muted src="${audioUrl}"></video>
          </ytd-channel-video-player-renderer>
        </ytd-browse>
        <ytd-watch-flexy video-id="normal-spa-vid">
          <div id="movie_player">
            <video id="main-watch-video" class="html5-main-video" muted src="${audioUrl}"></video>
          </div>
          <ytd-watch-metadata>
            <h1><yt-formatted-string>Actual Normal Video</yt-formatted-string></h1>
            <div id="owner">
              <ytd-video-owner-renderer>
                <ytd-channel-name id="channel-name"><a href="/@normal-creator">Normal Creator</a></ytd-channel-name>
              </ytd-video-owner-renderer>
            </div>
          </ytd-watch-metadata>
        </ytd-watch-flexy>
      </ytd-page-manager>
    </body></html>`;

    await extension.context.route('https://www.youtube.com/**', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body
    }));

    const page = await extension.context.newPage();
    await page.goto('https://www.youtube.com/watch?v=normal-spa-vid');
    await page.waitForTimeout(2000);

    await page.locator('#main-watch-video').evaluate(async (video) => {
      await video.play();
      video.currentTime = 2;
      document.dispatchEvent(new Event('yt-navigate-start'));
    });

    await expect.poll(() => options.evaluate(() => db_getVideoById('normal-spa-vid'))).toMatchObject({
      videoId: 'normal-spa-vid',
      title: 'Actual Normal Video',
      channel: 'Normal Creator',
      channelUrl: 'https://www.youtube.com/@normal-creator',
      time: 2,
      duration: 3
    });
    const savedNormal = await options.evaluate(() => db_getVideoById('normal-spa-vid'));
    expect(savedNormal.live).toBeUndefined();

    // Simulate browser Back (popstate) while <video> still holds normal-spa-vid at the end.
    await page.evaluate(() => {
      const video = document.getElementById('main-watch-video');
      video.currentTime = 2.99;
      history.pushState({}, '', '/watch?v=back-target-vid');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForTimeout(500);

    const targetAfterBack = await options.evaluate(() => db_getVideoById('back-target-vid'));
    expect(targetAfterBack).toMatchObject({
      videoId: 'back-target-vid',
      title: 'Original Target Title',
      channel: 'Target Creator',
      time: 15,
      duration: 200,
      watched: false
    });
  } finally {
    await extension.close();
  }
});

test('resumeVideo respects explicit &t= URL timestamps and db_recordPlayback preserves title/duration', async () => {
  test.setTimeout(60000);
  const extension = await launchExtension();
  try {
    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options.html`);
    await seedVideo(options, {
      videoId: 'timestamp-vid',
      title: 'Saved Video Title',
      channel: 'Saved Creator',
      time: 2,
      duration: 100,
      watched: false
    });

    // Empty title / zero duration playback sample must preserve existing title and duration.
    const preserved = await options.evaluate(async () => {
      await db_recordPlayback({
        videoId: 'timestamp-vid',
        title: '',
        channel: '',
        channelUrl: '',
        currentTime: 2,
        duration: 0,
        progress: 0,
        streamState: 'normal',
        watchedThreshold: 95,
        sampleAt: Date.now(),
        liveWatchDelta: 0,
        rewatch: false,
        suppressCompletion: false
      });
      return db_getVideoById('timestamp-vid');
    });
    expect(preserved).toMatchObject({ title: 'Saved Video Title', duration: 100 });

    const samples = 8000 * 5;
    const wav = Buffer.alloc(44 + samples);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36);
    wav.writeUInt32LE(samples, 40); wav.fill(128, 44);
    const body = `<!doctype html><html><head><title>Saved Video Title - YouTube</title></head><body>
      <ytd-watch-flexy video-id="timestamp-vid">
        <div id="movie_player">
          <video id="main-watch-video" class="html5-main-video" muted src="data:audio/wav;base64,${wav.toString('base64')}"></video>
        </div>
      </ytd-watch-flexy>
    </body></html>`;

    await extension.context.route('https://www.youtube.com/**', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body
    }));

    // With explicit &t=4s, resumeVideo must not overwrite currentTime back to saved 2s.
    const pageWithT = await extension.context.newPage();
    await pageWithT.goto('https://www.youtube.com/watch?v=timestamp-vid&t=4s');
    await pageWithT.waitForTimeout(2000);
    const timeWithT = await pageWithT.locator('#main-watch-video').evaluate((v) => v.currentTime);
    expect(timeWithT).toBe(0);

    // Without &t=, resumeVideo resumes to saved 2s.
    const pageNoT = await extension.context.newPage();
    await pageNoT.goto('https://www.youtube.com/watch?v=timestamp-vid');
    await expect.poll(() => pageNoT.locator('#main-watch-video').evaluate((v) => v.currentTime)).toBe(2);
  } finally {
    await extension.close();
  }
});
