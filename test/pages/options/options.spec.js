'use strict';

const { test, expect } = require('@playwright/test');
const { launchExtension } = require('../../helpers/extension.js');

const setToggle = async (page, selector, enabled) => {
  const toggle = page.locator(selector);
  if ((await toggle.isChecked()) !== enabled) {
    await page.locator('label.toggle', { has: toggle }).click();
  }
  await expect(toggle).toBeChecked({ checked: enabled });
};

test('options persist display, playback, redirect, and backup settings', async () => {
  const extension = await launchExtension();

  try {
    const optionsPage = await extension.context.newPage();
    await optionsPage.goto(`chrome-extension://${extension.extensionId}/options.html`);
    const welcomeCard = optionsPage.locator('#welcomeCard');
    const localDataNotice = optionsPage.locator('#local-data-notice');
    await expect(welcomeCard).toBeVisible();
    await expect(localDataNotice).toBeHidden();
    await expect(optionsPage.locator('#history-redirect-row')).toHaveClass(/onboarding-highlight/);
    await expect(optionsPage.locator('#subscriptions-redirect-row')).toHaveClass(/onboarding-highlight/);
    await expect(optionsPage.locator('#backup-reminder-row')).toHaveClass(/onboarding-highlight/);
    await expect(welcomeCard).toHaveClass(/panel/);
    await expect(welcomeCard).not.toHaveClass(/welcome-card/);
    await expect(welcomeCard.locator('.panel-title')).toHaveText([
      'Welcome to WatchHistory for YouTube™',
      'Important Data Notice',
      'Recommended Settings'
    ]);
    await expect(welcomeCard.locator('ul')).toHaveCount(0);
    await expect(welcomeCard.locator('p').filter({ hasText: 'Please review our' })).toBeVisible();
    await expect(welcomeCard.locator('#dismissWelcome')).toHaveText('I understand');
    await expect(welcomeCard).toContainText('Backup reminder');
    await expect(welcomeCard.locator('a[href="https://github.com/GeorgeElliott/yt-watch-history/blob/main/PRIVACY.md"]')).toHaveText('Privacy Policy');
    await expect(welcomeCard.locator('a[href="https://github.com/GeorgeElliott/yt-watch-history/blob/main/LICENSE"]')).toHaveText('MIT License');
    await welcomeCard.locator('#dismissWelcome').click();
    await expect(localDataNotice).toBeVisible();
    await setToggle(optionsPage, '#badge-toggle', false);
    await setToggle(optionsPage, '#redirect-toggle', true);
    await setToggle(optionsPage, '#subs-redirect-toggle', true);
    await setToggle(optionsPage, '#hide-shorts-toggle', true);
    await setToggle(optionsPage, '#hide-watched-default-toggle', true);
    await setToggle(optionsPage, '#pickup-shelf-toggle', false);
    await setToggle(optionsPage, '#background-playback-toggle', true);
    await setToggle(optionsPage, '#ghostModeOptions', true);
    await optionsPage.locator('#watched-threshold-input').fill('82');
    await optionsPage.locator('#watched-threshold-input').press('Tab');
    await optionsPage.locator('#backup-reminder-select').selectOption('monthly');
    await optionsPage.reload();

    await expect(optionsPage.locator('#badge-toggle')).not.toBeChecked();
    await expect(optionsPage.locator('#redirect-toggle')).toBeChecked();
    await expect(optionsPage.locator('#subs-redirect-toggle')).toBeChecked();
    await expect(optionsPage.locator('#hide-shorts-toggle')).toBeChecked();
    await expect(optionsPage.locator('#hide-watched-default-toggle')).toBeChecked();
    await expect(optionsPage.locator('#pickup-shelf-toggle')).not.toBeChecked();
    await expect(optionsPage.locator('#background-playback-toggle')).toBeChecked();
    await expect(optionsPage.locator('#ghostModeOptions')).toBeChecked();
    await expect(optionsPage.locator('#watched-threshold-input')).toHaveValue('82');
    await expect(optionsPage.locator('#backup-reminder-select')).toHaveValue('monthly');
  } finally {
    await extension.close();
  }
});

test('options query string highlights redirect settings after setup', async () => {
  const extension = await launchExtension();

  try {
    const optionsPage = await extension.context.newPage();
    await optionsPage.goto(`chrome-extension://${extension.extensionId}/options.html`);
    await optionsPage.locator('#dismissWelcome').click();

    await optionsPage.goto(`chrome-extension://${extension.extensionId}/options.html?highlight=redirects`);
    await expect(optionsPage.locator('#history-redirect-row')).toHaveClass(/onboarding-highlight/);
    await expect(optionsPage.locator('#subscriptions-redirect-row')).toHaveClass(/onboarding-highlight/);
    for (const selector of ['#history-redirect-row', '#subscriptions-redirect-row']) {
      const borders = await optionsPage.locator(selector).evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor];
      });
      expect(borders).toEqual(['rgb(21, 101, 192)', 'rgb(21, 101, 192)', 'rgb(21, 101, 192)', 'rgb(21, 101, 192)']);
    }
  } finally {
    await extension.close();
  }
});

test('options query string highlights the backup reminder setting', async () => {
  const extension = await launchExtension();

  try {
    const optionsPage = await extension.context.newPage();
    await optionsPage.goto(`chrome-extension://${extension.extensionId}/options.html?highlight=backup`);
    await expect(optionsPage.locator('#backup-reminder-row')).toHaveClass(/onboarding-highlight/);
    const borders = await optionsPage.locator('#backup-reminder-row').evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor];
    });
    expect(borders).toEqual(['rgb(21, 101, 192)', 'rgb(21, 101, 192)', 'rgb(21, 101, 192)', 'rgb(21, 101, 192)']);
  } finally {
    await extension.close();
  }
});

test('bug report panel reveals and hides the obfuscated email on Options and How it works', async () => {
  const extension = await launchExtension();

  try {
    const manifest = await extension.serviceWorker.evaluate(() => chrome.runtime.getManifest());
    for (const pageName of ['options.html', 'how-it-works.html']) {
      const page = await extension.context.newPage();
      await page.goto(`chrome-extension://${extension.extensionId}/${pageName}`);

      const panel = page.locator('#report-bug');
      const revealBtn = panel.locator('#reveal-email-btn');
      const emailDisplay = panel.locator('#email-display');

      await expect(panel).toBeVisible();
      await expect(panel).not.toHaveClass(/onboarding-highlight/);
      await expect(panel).not.toContainText('—');
      await expect(panel.locator('a[href="https://github.com/GeorgeElliott/yt-watch-history/issues/new"]')).toBeVisible();
      await expect(revealBtn).toHaveText('Reveal email');
      await expect(revealBtn).toHaveAttribute('aria-expanded', 'false');
      await expect(emailDisplay).toBeEmpty();

      await revealBtn.click();
      await expect(revealBtn).toHaveText('Hide email');
      await expect(revealBtn).toHaveAttribute('aria-expanded', 'true');
      const mailtoLink = emailDisplay.locator('a.contact-email-link');
      await expect(mailtoLink).toHaveText(/@gmail\.com$/);
      await expect(mailtoLink).toHaveAttribute('href', new RegExp(`^mailto:.*subject=WatchHistory%20for%20YouTube%20v${manifest.version.replace(/\./g, '\\.')}`));
      await expect(emailDisplay.getByRole('button', { name: 'Copy email' })).toBeVisible();

      await revealBtn.click();
      await expect(revealBtn).toHaveText('Reveal email');
      await expect(revealBtn).toHaveAttribute('aria-expanded', 'false');
      await expect(emailDisplay).toBeEmpty();

      await page.goto(`chrome-extension://${extension.extensionId}/${pageName}#report-bug`);
      await expect(panel).toHaveClass(/onboarding-highlight/);
      const borders = await panel.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor];
      });
      expect(borders).toEqual(['rgb(21, 101, 192)', 'rgb(21, 101, 192)', 'rgb(21, 101, 192)', 'rgb(21, 101, 192)']);
      await page.close();
    }
  } finally {
    await extension.close();
  }
});