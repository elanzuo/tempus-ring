import { expect, test, type Page } from '@playwright/test';

async function saved(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('tempus_ring_preferences') ?? '{}'));
}

test('a missing saved language can be reloaded independently during editing', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'tempus_ring_preferences',
      JSON.stringify({ language: 'ja', theme: 'nightfall' })
    )
  );
  await page.route(/\/ja\.json/, (r) => r.abort());
  await page.goto('/');
  await page.click('#settings-button');
  await expect(page.locator('#language-select')).toHaveValue('ja');
  await expect(page.locator('#language-select option[value=ja]')).toContainText('unavailable');
  await expect(page.locator('.settings-recovery')).toContainText('English');
  await expect(page.locator('.nightfall-tick')).toHaveCount(100);
  await page.fill('#work-duration', '35');
  await page.unrouteAll();
  await page.click('.settings-reapply');
  await expect(page.locator('#settings-panel h2')).toHaveText('設定');
  await expect(page.locator('.settings-recovery')).toBeHidden();
  await expect(page.locator('#work-duration')).toHaveValue('35');
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-panel')).toBeHidden();
  expect(await saved(page)).toEqual({ language: 'ja', theme: 'nightfall' });
  await page.click('#settings-button');
  await expect(page.locator('#settings-panel h2')).toHaveText('設定');
});

test('an unavailable saved theme does not prevent editing or force a fallback write', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('tempus_ring_preferences', JSON.stringify({ theme: 'nightfall' }))
  );
  await page.route(/nightfall\.css/, (r) => r.abort());
  await page.goto('/');
  await page.click('#settings-button');
  await expect(page.locator('.settings-recovery')).toContainText('Cloudlight');
  await expect(page.locator('#theme-select')).toHaveValue('nightfall');
  await page.fill('#work-duration', '37');
  await page.click('.settings-btn-primary');
  await expect(page.locator('#timer-display')).toHaveText('37:00');
  expect(await saved(page)).toMatchObject({ theme: 'nightfall', workDuration: 2220 });
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'dawn-dusk');
  await expect(page.locator('.dawn-dusk-tick')).toHaveCount(100);
  await expect(page.locator('.settings-reapply')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cloudlight-tick')).toHaveCount(100);
  await expect(page.locator('.button--theme')).toBeEnabled();
  await page.click('.button--theme');
  await expect(page.locator('.dawn-dusk-tick')).toHaveCount(100);
  expect(await saved(page)).toMatchObject({ theme: 'dawn-dusk', workDuration: 2220 });
});

for (const action of ['save', 'discard']) {
  test(`joint restore failure keeps the preview intact before ${action}`, async ({ page }) => {
    await page.goto('/');
    await page.click('#settings-button');
    await page.selectOption('#language-select', 'ja');
    await page.selectOption('#theme-select', 'nightfall');
    await expect(page.locator('.nightfall-tick')).toHaveCount(100);
    await page.evaluate(() => {
      const original = CSSStyleDeclaration.prototype.setProperty;
      CSSStyleDeclaration.prototype.setProperty = function (key, value, priority) {
        if (this === document.documentElement.style && key === '--primary-color')
          throw new Error('injected root activation failure');
        return original.call(this, key, value, priority);
      };
    });
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-discard')).toBeVisible();
    await expect(page.locator('#settings-panel h2')).toHaveText('設定');
    await expect(page.locator('html')).toHaveClass('theme-nightfall');
    await expect(page.locator('.nightfall-tick')).toHaveCount(100);
    await expect(page.locator('.timer-face-preview')).toHaveCount(0);
    expect(await saved(page)).toEqual({});
    await page.click(action === 'save' ? '.settings-btn-primary' : '.settings-discard');
    await expect(page.locator('#settings-panel')).toBeHidden();
    if (action === 'save') {
      expect(await saved(page)).toMatchObject({ language: 'ja', theme: 'nightfall' });
    } else {
      expect(await saved(page)).toEqual({});
      await expect(page.locator('#timer-renderer')).toHaveCount(0);
      await expect(page.locator('#start-btn')).toBeEnabled();
      await page.click('#settings-button');
      await expect(page.locator('#settings-panel h2')).toHaveText('Settings');
    }
  });
}
