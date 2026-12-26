import { expect, test } from '@playwright/test';

test('dedicated settings loads its own layout without mounting the timer', async ({ page }) => {
  await page.setViewportSize({ width: 540, height: 460 });
  await page.addInitScript(() => {
    // Keep the window at the ready handshake without a native main process.
    Object.assign(window, {
      __TAURI_INTERNALS__: { transformCallback: () => 1, invoke: async () => 1 },
    });
  });
  const dialStyles: string[] = [];
  page.on('request', (request) => {
    if (/\/themes\/.*\.css/.test(request.url())) dialStyles.push(request.url());
  });
  await page.goto('/?window=settings&theme=nightfall');
  await expect(page.locator('.settings-window-shell')).toBeVisible();
  await expect(page.locator('.settings-form')).toHaveCSS('background-color', 'rgb(22, 32, 50)');
  await expect(page.locator('.settings-footer')).toHaveCSS('border-top-color', 'rgb(43, 57, 80)');
  for (const [token, value] of Object.entries({
    '--surface-color': '#162032',
    '--border-color': '#2b3950',
    '--text-primary': '#f8fafc',
    '--accent-color': '#a855f7',
  })) {
    await expect(page.locator('html')).toHaveCSS(token, value);
  }
  expect(dialStyles).toEqual([]);
  await expect(page.locator('.settings-header')).toBeHidden();
  await expect(page.locator('#timer-display')).toHaveCount(0);
  await expect(page.locator('.settings-footer')).toBeInViewport();
  expect(await page.locator('.settings-form').boundingBox()).toMatchObject({
    x: 0,
    y: 0,
    width: 540,
    height: 460,
  });

  // A hidden WebKit window can pause transitions before the first visible frame.
  const colors = await page.locator('#theme-select').evaluate((field) => {
    const root = document.documentElement;
    const read = () => [getComputedStyle(field).color, getComputedStyle(field).backgroundColor];
    const dark = read();
    root.classList.replace('theme-nightfall', 'theme-cloudlight');
    const light = read();
    root.classList.replace('theme-cloudlight', 'theme-nightfall');
    return [dark, light, read()];
  });
  const night = ['rgb(248, 250, 252)', 'rgb(15, 23, 42)'];
  expect(colors).toEqual([night, ['rgb(24, 24, 27)', 'rgb(255, 255, 255)'], night]);
});

test('compact timer respects reduced motion and hides editing controls in print', async ({
  page,
}) => {
  await page.setViewportSize({ width: 350, height: 500 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('#start-btn')).toBeInViewport({ ratio: 1 });
  await page.click('#start-btn');
  await expect(page.locator('.timer-dot.current')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.cloudlight-hand')).toHaveCSS('transition-duration', '0s');
  await page.keyboard.press('Control+,');
  await expect(page.locator('#settings-panel')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#settings-panel')).toBeHidden();
  await expect(page.locator('#timer-display')).toBeVisible();
});

test('compact main window resolves layout tokens and owns its feedback banner', async ({
  page,
}) => {
  await page.setViewportSize({ width: 350, height: 500 });
  await page.goto('/');
  await expect(page.locator('#start-btn')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.settings-feedback--banner')).toHaveCSS('position', 'fixed');
  const missing = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return [
      '--spacing-xs',
      '--spacing-sm',
      '--spacing-md',
      '--spacing-lg',
      '--spacing-xl',
      '--ui-font-size-xs',
      '--ui-font-size-sm',
      '--ui-font-size-base',
    ].filter((name) => !root.getPropertyValue(name).trim());
  });
  expect(missing).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(350);
});
