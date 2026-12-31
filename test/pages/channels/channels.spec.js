'use strict';

const { test, expect } = require('@playwright/test');
const { launchExtension, seedVideo } = require('../../helpers/extension.js');

test('channels page orders by unique videos, pins favorites, falls back to last video thumbnail, and deep-links to History', async () => {
  const extension = await launchExtension();

  try {
    const optionsPage = await extension.context.newPage();
    await optionsPage.goto(`chrome-extension://${extension.extensionId}/options.html`);

    const avatarUrl = 'https://yt3.ggpht.com/channel-alpha-avatar=s88-c-k-c0x00ffffff-no-rj';

    // Seed 3 channels:
    // - Alpha: 3 unique videos (1 watch each), has channelAvatar
    // - Beta: 1 unique video (6 total watches), NO channelAvatar -> should fall back to latest video thumbnail
    // - Gamma: 2 unique videos (2 watches), broken avatar URL -> should fall back to latest video thumbnail on error
    await seedVideo(optionsPage, {
      videoId: 'alpha-vid-01', title: 'Alpha Video 1', channel: 'Alpha Channel',
      channelUrl: 'https://www.youtube.com/@alpha', channelAvatar: avatarUrl,
      watched: true, watchCount: 1, timestamp: 1700000003000
    });
    await seedVideo(optionsPage, {
      videoId: 'alpha-vid-02', title: 'Alpha Video 2', channel: 'Alpha Channel',
      channelUrl: 'https://www.youtube.com/@alpha',
      watched: false, watchCount: 0, timestamp: 1700000002000
    });
    await seedVideo(optionsPage, {
      videoId: 'alpha-vid-03', title: 'Alpha Video 3', channel: 'Alpha Channel',
      channelUrl: '',
      watched: false, watchCount: 0, timestamp: 1700000001000
    });
    await seedVideo(optionsPage, {
      videoId: 'beta-vid-001', title: 'Beta Video 1', channel: 'Beta Channel',
      channelUrl: 'https://www.youtube.com/@beta',
      watched: true, watchCount: 6, timestamp: 1700000004000
    });
    await seedVideo(optionsPage, {
      videoId: 'gamma-vid-01', title: 'Gamma Video 1', channel: 'Gamma Channel',
      channelUrl: 'https://www.youtube.com/@gamma',
      watched: true, watchCount: 1, timestamp: 1700000005000
    });
    await seedVideo(optionsPage, {
      videoId: 'gamma-vid-02', title: 'Gamma Video 2', channel: 'Gamma Channel',
      channelUrl: 'https://www.youtube.com/@gamma',
      watched: true, watchCount: 1, timestamp: 1700000000500
    });

    const channelsPage = await extension.context.newPage();
    // Intercept external avatar/thumbnail images so tests stay offline and deterministic.
    await channelsPage.route('https://yt3.ggpht.com/**', (route) => route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56"><circle cx="28" cy="28" r="28" fill="#1565C0"/></svg>'
    }));
    await channelsPage.route('https://i.ytimg.com/**', (route) => route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="50"><rect width="88" height="50" fill="#333"/></svg>'
    }));

    await channelsPage.goto(`chrome-extension://${extension.extensionId}/channels.html`);

    await expect(channelsPage.locator('#stat-channels')).toHaveText('3');
    await expect(channelsPage.locator('#stat-pinned')).toHaveText('0');

    // Default sort: Most viewed unique videos -> Alpha (3), Gamma (2), Beta (1).
    const otherNames = channelsPage.locator('#channels-container .channel-name');
    await expect(otherNames).toHaveText(['Alpha Channel', 'Gamma Channel', 'Beta Channel']);

    // Alpha uses its profile pic (.channel-avatar); Beta falls back to its last watched video thumbnail.
    const alphaImg = channelsPage.locator('#channels-container .channel-card').nth(0).locator('img.channel-media');
    await expect(alphaImg).toHaveClass(/channel-avatar/);
    await expect(alphaImg).toHaveAttribute('src', avatarUrl);

    const betaImg = channelsPage.locator('#channels-container .channel-card').nth(2).locator('img.channel-media');
    await expect(betaImg).toHaveClass(/channel-thumb-fallback/);
    await expect(betaImg).toHaveAttribute('src', 'https://i.ytimg.com/vi/beta-vid-001/mqdefault.jpg');

    // Pin Beta Channel -> moves into Pinned section at top and persists across reload.
    await channelsPage.locator('#channels-container .channel-card').nth(2).locator('.channel-pin-btn').click();
    await expect(channelsPage.locator('#stat-pinned')).toHaveText('1');
    await expect(channelsPage.locator('#pinned-channels-container .channel-name')).toHaveText(['Beta Channel']);
    await expect(channelsPage.locator('#channels-container .channel-name')).toHaveText(['Alpha Channel', 'Gamma Channel']);

    await channelsPage.reload();
    await expect(channelsPage.locator('#pinned-channels-container .channel-name')).toHaveText(['Beta Channel']);
    await expect(channelsPage.locator('#stat-pinned')).toHaveText('1');

    // "Pinned only" filter hides non-pinned channels.
    await channelsPage.locator('#pinned-only-toggle').check();
    await expect(channelsPage.locator('#all-channels-section')).toBeHidden();
    await expect(channelsPage.locator('#pinned-channels-container .channel-card')).toHaveCount(1);
    await channelsPage.locator('#pinned-only-toggle').uncheck();

    // Sort by Name A-Z updates ordering.
    await channelsPage.locator('#sort-select').selectOption('name');
    await expect(channelsPage.locator('#channels-container .channel-name')).toHaveText(['Alpha Channel', 'Gamma Channel']);

    // Clicking "View videos" navigates to History filtered to Alpha Channel.
    await channelsPage.locator('#channels-container .channel-card').first().getByRole('link', { name: 'View videos' }).click();
    await expect(channelsPage).toHaveURL(/history\.html\?channel=Alpha%20Channel/);
    await expect(channelsPage.locator('#channel-filter-chip')).toBeVisible();
    await expect(channelsPage.locator('#channel-filter-label')).toHaveText('Channel: Alpha Channel');
    await expect(channelsPage.locator('.video-card')).toHaveCount(3);

    // Clearing the channel filter restores all 6 videos.
    await channelsPage.locator('#clear-channel-filter').click();
    await expect(channelsPage.locator('#channel-filter-chip')).toBeHidden();
    await expect(channelsPage.locator('.video-card')).toHaveCount(6);
  } finally {
    await extension.close();
  }
});

test('popup nav renders 5 links cleanly within 400px width without overflow', async () => {
  const extension = await launchExtension();
  try {
    const popupPage = await extension.context.newPage();
    await popupPage.setViewportSize({ width: 400, height: 560 });
    await popupPage.goto(`chrome-extension://${extension.extensionId}/popup.html`);

    const navLinks = popupPage.locator('.popup-nav a');
    await expect(navLinks).toHaveCount(5);
    await expect(popupPage.locator('#open-channels')).toBeVisible();

    const overflow = await popupPage.locator('.popup-nav').evaluate((nav) => ({
      scrollWidth: nav.scrollWidth,
      clientWidth: nav.clientWidth
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  } finally {
    await extension.close();
  }
});
