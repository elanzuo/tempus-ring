import { expect, test } from '@playwright/test';

// Keep the window at the ready handshake without a native main process.
function mockWindowTransport() {
  Object.assign(window, {
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      invoke: async (command: string) => {
        if (command === 'plugin:app|version') return '2.3.4-beta.1';
        if (command === 'update_status') {
          return {
            phase: 'available',
            version: '2.3.5',
            notes: 'New timer features',
            percent: 0,
            checked: 0,
            options: { automatic: true, autoDownload: false, preview: true },
          };
        }
        return 1;
      },
    },
  });
}

test('the dedicated footer shows the running desktop version at minimum size', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 420 });
  await page.addInitScript(mockWindowTransport);
  await page.goto('/?window=settings');
  const footer = page.locator('.settings-footer');
  await expect(footer.getByText('Tempus Ring v2.3.4-beta.1')).toBeInViewport({ ratio: 1 });
  await expect(footer.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });
});

test('dedicated settings loads its own layout without mounting the timer', async ({ page }) => {
  await page.setViewportSize({ width: 540, height: 460 });
  await page.addInitScript(mockWindowTransport);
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
  const footer = page.locator('.settings-footer');
  await expect(footer.getByText(/^Tempus Ring v\d+\.\d+\.\d+/)).toBeInViewport({ ratio: 1 });
  await expect(footer.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });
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

test('all theme palettes agree across the timer and dedicated settings window', async ({
  page,
  context,
}) => {
  const settings = await context.newPage();
  await settings.addInitScript(mockWindowTransport);
  const palette = (target: typeof page) =>
    target.locator('html').evaluate((root) => {
      const style = getComputedStyle(root);
      return [
        '--background-color',
        '--text-color',
        '--primary-color',
        '--secondary-color',
        '--accent-color',
      ].map((key) => style.getPropertyValue(key).trim());
    });
  await page.goto('/');
  for (const theme of ['cloudlight', 'dawn-dusk', 'nightfall']) {
    await page.bringToFront();
    if (theme !== 'cloudlight') await page.click('.button--theme');
    await expect(page.locator('html')).toHaveClass('theme-' + theme);
    await settings.goto('/?window=settings&theme=' + theme);
    await expect(settings.locator('.settings-window-shell')).toBeVisible();
    const shared = await palette(settings);
    expect(shared.every(Boolean)).toBe(true);
    expect(await palette(page)).toEqual(shared);
  }
});

test('About exposes the correct update actions in the smallest desktop window', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 460, height: 420 });
  await page.addInitScript(mockWindowTransport);
  await page.goto('/?window=settings');
  await page.getByRole('button', { name: 'About' }).click();
  const about = page.locator('[data-section="about"]');
  await expect(about.getByText('Tempus Ring v2.3.4-beta.1')).toBeInViewport();
  await expect(about.getByText('v2.3.5 available')).toBeInViewport();
  await expect(about.getByRole('button', { name: 'Download' })).toBeInViewport();
  await expect(about.getByRole('button', { name: 'Install and restart' })).toBeHidden();
  await expect(about.getByLabel('Check daily')).toBeChecked();
  await expect(about.getByLabel('Auto-download updates')).not.toBeChecked();
  expect(errors).toEqual([]);
});

test('opening settings leaves the first focus ring for Tab navigation', async ({ page }) => {
  await page.setViewportSize({ width: 540, height: 460 });
  await page.addInitScript(mockWindowTransport);
  await page.goto('/?window=settings&theme=nightfall');
  const shell = page.locator('.settings-window-shell');
  const appearance = page.locator('.settings-nav-item').first();
  await expect(shell).toBeFocused({ timeout: 2000 });
  await expect(shell).toHaveCSS('outline-style', 'none');
  await expect(appearance).toHaveClass(/is-active/);
  await expect(appearance).toHaveCSS('outline-style', 'none');

  await page.keyboard.press('Tab');
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(page.locator('.settings-nav-item').nth(1)).toBeFocused();
  await expect(appearance).toHaveCSS('outline-style', 'none');
});
