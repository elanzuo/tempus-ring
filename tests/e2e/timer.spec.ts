import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#timer-display')).toHaveText('25:00');
});

test('initial timer and session state', async ({ page }) => {
  await expect(page.locator('#start-btn')).toBeEnabled();
  await expect(page.locator('#reset-btn')).toBeDisabled();
  await expect(page.locator('#pause-btn')).toBeHidden();
  await expect(page.locator('.timer-dot')).toHaveCount(4);
  await expect(page.locator('.timer-dot.completed')).toHaveCount(0);
});

test('start counts down', async ({ page }) => {
  await page.click('#start-btn');
  await expect(page.locator('#pause-btn')).toBeVisible();
  await expect(page.locator('#timer-display')).toHaveText(/24:5\d/);
});

test('pause freezes time and resume continues', async ({ page }) => {
  const display = page.locator('#timer-display');
  await page.click('#start-btn');
  await expect(display).toHaveText(/24:5\d/);
  await page.click('#pause-btn');
  await expect(page.locator('#start-btn')).toBeVisible();
  const paused = await display.innerText();
  await page.waitForTimeout(1200);
  await expect(display).toHaveText(paused);
  await page.click('#start-btn');
  await expect(display).not.toHaveText(paused);
  await expect(display).toHaveText(/24:5\d/);
});

test('reset returns to the full work duration', async ({ page }) => {
  await page.click('#start-btn');
  await expect(page.locator('#timer-display')).toHaveText(/24:5\d/);
  await page.click('#reset-btn');
  await expect(page.locator('#timer-display')).toHaveText('25:00');
  await expect(page.locator('#reset-btn')).toBeDisabled();
});

test('progress advances on the clock face', async ({ page }) => {
  await page.click('#start-btn');
  await expect.poll(() => page.locator('.cloudlight-hand').evaluate(
    el => parseFloat(getComputedStyle(el).getPropertyValue('--rotation'))
  )).toBeGreaterThan(0);
});

test('resetting incomplete work preserves session count', async ({ page }) => {
  await page.click('#start-btn');
  await page.click('#reset-btn');
  await expect(page.locator('.timer-dot.completed')).toHaveCount(0);
  await expect(page.locator('.timer-dot')).toHaveCount(4);
});

test('manual completion paints the next snapshot before another click', async ({ page }) => {
  await page.clock.install();
  await page.reload();
  await page.click('#settings-button');
  await page.fill('#work-duration', '1');
  await page.fill('#short-break-duration', '1');
  await page.fill('#sessions-until-long-break', '2');
  await page.uncheck('#sound-enabled');
  await page.click('.settings-btn-primary');
  const display = page.locator('#timer-display');
  await expect(display).toHaveText('01:00');
  await expect(page.locator('.timer-dot.remaining')).toHaveCount(2);
  await page.click('#start-btn');
  await expect(page.locator('.timer-dot.current')).toHaveCount(1);
  await page.clock.fastForward(61500);
  await expect(page.locator('[data-phase="short_break"][data-status="waiting"]')).toBeVisible();
  await expect(page.locator('.timer-dot.completed')).toHaveCount(1);
  await expect(page.locator('.timer-dot.current')).toHaveCount(0);
  await expect(display).toHaveText('01:00');
  await expect
    .poll(() =>
      page.locator('.cloudlight-hand').evaluate((el) => el.style.getPropertyValue('--rotation'))
    )
    .toBe('0deg');
  await page.click('#start-btn');
  await page.clock.fastForward(61500);
  await expect(page.locator('[data-phase="work"][data-status="waiting"]')).toBeVisible();
  await page.click('#start-btn');
  await page.clock.fastForward(61500);
  await expect(display).toHaveText('15:00');
  await expect(page.locator('.timer-dot.completed')).toHaveCount(2);
  await page.click('#start-btn');
  await page.clock.fastForward(901000);
  await expect(display).toHaveText('01:00');
  await expect(page.locator('.timer-dot.remaining')).toHaveCount(2);
});
