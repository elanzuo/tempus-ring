import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveClass('theme-cloudlight');
});

test('settings open and close', async ({ page }) => {
  await page.click('#settings-button');
  await expect(page.locator('#settings-panel h2')).toBeVisible();
  await page.click('.settings-close-btn');
  await expect(page.locator('#settings-panel')).toBeHidden();
});

test('lists all registered themes', async ({ page }) => {
  await page.click('#settings-button');
  await expect(page.locator('#theme-select option')).toHaveText(['Cloudlight', 'Afterglow', 'Nightfall']);
});

test('switcher cycles through all three loaded stylesheets', async ({ page }) => {
  for (const theme of ['dawn-dusk', 'nightfall', 'cloudlight']) {
    await page.click('.button--theme');
    await expect(page.locator('html')).toHaveClass('theme-' + theme);
    await expect(page.locator('#timer-display')).toHaveText('25:00');
    await expect.poll(() => page.evaluate(name =>
      Array.from(document.styleSheets).some(sheet => sheet.href?.includes(name) && sheet.cssRules.length > 0),
      theme
    )).toBe(true);
  }
});

test('saved Nightfall theme survives a reload', async ({ page }) => {
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'nightfall');
  await page.click('.settings-btn-primary');
  await expect(page.locator('html')).toHaveClass('theme-nightfall');
  await page.reload();
  await page.click('#settings-button');
  await expect(page.locator('#theme-select')).toHaveValue('nightfall');
});

test('cancel restores the previous theme', async ({ page }) => {
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'nightfall');
  await page.click('.settings-footer .settings-btn-secondary');
  await page.click('#settings-button');
  await expect(page.locator('#theme-select')).toHaveValue('cloudlight');
  await expect(page.locator('html')).toHaveClass('theme-cloudlight');
});

test('changing theme keeps the timer running', async ({ page }) => {
  await page.click('#start-btn');
  await expect(page.locator('.button--theme')).toBeEnabled();
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'nightfall');
  await page.click('.settings-btn-primary');
  await expect(page.locator('html')).toHaveClass('theme-nightfall');
  await expect(page.locator('#pause-btn')).toBeVisible();
  await expect(page.locator('#timer-display')).toHaveText(/24:5\d/);
});

test('keeps mounted icons through theme and language previews', async ({ page }) => {
  await expect(page.locator('#settings-button')).toBeEnabled();
  const icons = page.locator('svg[data-lucide]');
  await expect(icons).toHaveCount(11);
  const original = await icons.elementHandles();
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'nightfall');
  await page.selectOption('#language-select', 'ja');
  await expect(page.locator('#settings-panel h2')).toContainText('設定');
  await page.click('.settings-close-btn');
  await expect(page.locator('html')).toHaveClass('theme-cloudlight');
  await expect(icons).toHaveCount(original.length);
  for (const icon of original) expect(await icon.evaluate((node) => node.isConnected)).toBe(true);
  await expect(page.locator('i[data-lucide]')).toHaveCount(0);
});
