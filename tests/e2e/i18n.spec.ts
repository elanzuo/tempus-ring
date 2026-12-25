import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.click('#settings-button');
});

test('lists all supported languages', async ({ page }) => {
  await expect(page.locator('#language-select option')).toHaveText(['English', '简体中文', '繁體中文', '日本語']);
});

for (const [language, label] of [['en', 'Work Duration'], ['zh-TW', '工作時長'], ['ja', '作業時間']]) {
  test('switch from Simplified Chinese to ' + language, async ({ page }) => {
    await page.selectOption('#language-select', 'zh-CN');
    await expect(page.locator('#settings-panel h2')).toHaveText('设置');
    await page.selectOption('#language-select', language);
    await expect(page.locator('label[for="work-duration"]')).toHaveText(label);
    await page.click('.settings-btn-primary');
    await page.reload();
    await page.click('#settings-button');
    await expect(page.locator('#language-select')).toHaveValue(language);
    await expect(page.locator('label[for="work-duration"]')).toHaveText(label);
  });
}

test('language change preserves running timer', async ({ page }) => {
  await page.click('.settings-close-btn');
  await page.click('#start-btn');
  await page.click('#settings-button');
  await page.selectOption('#language-select', 'ja');
  await page.click('.settings-btn-primary');
  await expect(page.locator('#timer-display')).toHaveText(/24:5\d/);
  await page.click('#settings-button');
  await expect(page.locator('#language-select')).toHaveValue('ja');
});

test('cancel restores language', async ({ page }) => {
  await page.selectOption('#language-select', 'zh-CN');
  await page.click('.settings-footer .settings-btn-secondary');
  await page.click('#settings-button');
  await expect(page.locator('#language-select')).toHaveValue('en');
  await expect(page.locator('#settings-panel h2')).toHaveText('Settings');
});

test('theme labels have no untranslated keys in any language', async ({ page }) => {
  for (const language of ['en', 'zh-CN', 'zh-TW', 'ja']) {
    await page.selectOption('#language-select', language);
    await expect(page.locator('#theme-select option')).toHaveText([/^(?!themes\.)\S/, /^(?!themes\.)\S/, /^(?!themes\.)\S/]);
  }
});
