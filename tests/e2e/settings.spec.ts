import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('tempus')) {
        const root = document.documentElement;
        root.dataset.writes = String(Number(root.dataset.writes ?? 0) + 1);
        if (root.dataset.full) throw new Error('Storage full');
      }
      return original.call(this, key, value);
    };
  });
  await page.goto('/');
  await expect(page.locator('#settings-button')).toBeEnabled();
});

async function preview(page: Page) {
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'dawn-dusk');
  await page.selectOption('#theme-select', 'nightfall');
  await page.selectOption('#language-select', 'zh-CN');
  await page.selectOption('#language-select', 'ja');
  await page.fill('#work-duration', '40');
  await expect(page.locator('html')).toHaveClass('theme-nightfall');
  await expect(page.locator('#timer-display')).toHaveText('25:00');
  await expect(page.locator('html')).not.toHaveAttribute('data-writes', /.+/);
}

for (const action of ['cancel', 'close', 'overlay', 'escape', 'reload']) {
  test(`discard without writes via ${action}`, async ({ page }) => {
    await preview(page);
    if (action === 'cancel') await page.click('.settings-footer .settings-btn-secondary');
    if (action === 'close') await page.click('.settings-close-btn');
    if (action === 'overlay') await page.mouse.click(2, 2);
    if (action === 'escape') await page.keyboard.press('Escape');
    if (action === 'reload') await page.reload();
    else await expect(page.locator('#settings-button')).toBeFocused();
    await expect(page.locator('#settings-button')).toBeVisible();
    await expect(page.locator('html')).toHaveClass('theme-cloudlight');
    await page.click('#settings-button');
    await expect(page.locator('#language-select')).toHaveValue('en');
    await expect(page.locator('#work-duration')).toHaveValue('25');
    await page.click('.settings-btn-primary');
    await expect(page.locator('#settings-panel')).toBeHidden();
    await expect(page.locator('html')).not.toHaveAttribute('data-writes', /.+/);
  });
}

test('one explicit write persists a complete draft', async ({ page }) => {
  await preview(page);
  await page.click('.settings-btn-primary');
  await expect(page.locator('#timer-display')).toHaveText('40:00');
  await expect(page.locator('html')).toHaveAttribute('data-writes', '1');
  await page.reload();
  await page.click('#settings-button');
  await expect(page.locator('#language-select')).toHaveValue('ja');
  await expect(page.locator('#theme-select')).toHaveValue('nightfall');
  await expect(page.locator('#work-duration')).toHaveValue('40');
});

test('quick theme persists without rounding legacy seconds', async ({ page }) => {
  await page.evaluate(() =>
    localStorage.setItem('tempus_ring_preferences', '{"workDuration":9,"shortBreakDuration":65}')
  );
  await page.reload();
  await page.click('.button--theme');
  await expect(page.locator('html')).toHaveClass('theme-dawn-dusk');
  await expect(page.locator('html')).toHaveAttribute('data-writes', '1');
  await page.reload();
  await expect(page.locator('html')).toHaveClass('theme-dawn-dusk');
  await page.click('#settings-button');
  await page.selectOption('#language-select', 'ja');
  await page.click('.settings-btn-primary');
  await expect(page.locator('#settings-panel')).toBeHidden();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('tempus_ring_preferences')!))
  ).toMatchObject({ workDuration: 9, shortBreakDuration: 65, language: 'ja' });
});

test('failed write keeps the draft and timer intact until retry', async ({ page }) => {
  await preview(page);
  await page.evaluate(() => {
    document.documentElement.dataset.full = 'yes';
  });
  await page.click('.settings-btn-primary');
  await expect(page.locator('.settings-form .settings-feedback')).toBeVisible();
  await expect(page.locator('#timer-display')).toHaveText('25:00');
  await expect(page.locator('#work-duration')).toHaveValue('40');
  await page.evaluate(() => {
    delete document.documentElement.dataset.full;
  });
  await page.click('.settings-btn-primary');
  await expect(page.locator('#timer-display')).toHaveText('40:00');
});

test('unavailable stylesheet cannot partially replace the last preview', async ({ page }) => {
  await page.route('**/nightfall.css*', (route) => route.abort());
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'dawn-dusk');
  await expect(page.locator('html')).toHaveClass('theme-dawn-dusk');
  const before = await page.locator('html').getAttribute('style');
  await page.selectOption('#theme-select', 'nightfall');
  await expect(page.locator('#theme-select')).toHaveValue('dawn-dusk');
  await expect(page.locator('.settings-form .settings-feedback')).toBeVisible();
  expect(await page.locator('html').getAttribute('style')).toBe(before);
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveClass('theme-cloudlight');
});

test('a completion uses committed notification preferences during preview', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    class NotificationStub extends EventTarget {
      static permission = 'granted';
      constructor(title: string) {
        super();
        document.documentElement.dataset.sent = title;
      }
      close() {}
    }
    Object.defineProperty(window, 'Notification', { value: NotificationStub, configurable: true });
  });
  await page.reload();
  await page.click('#start-btn');
  await page.click('#settings-button');
  await page.selectOption('#language-select', 'ja');
  await page.uncheck('#notifications-enabled');
  await page.check('#auto-start-breaks');
  await page.clock.fastForward(1501000);
  await expect(page.locator('html')).toHaveAttribute('data-sent', 'Work Session Complete!');
  await expect(page.locator('[data-phase=short_break][data-status=waiting]')).toHaveCount(1);
});

test('saved duration does not change an active period', async ({ page }) => {
  await page.click('#start-btn');
  await page.click('#settings-button');
  await page.fill('#work-duration', '40');
  await page.click('.settings-btn-primary');
  await expect(page.locator('#timer-display')).toHaveText(/24:5\d/);
  await page.click('#reset-btn');
  await expect(page.locator('#timer-display')).toHaveText('40:00');
});

test('Nightfall preview themes the settings panel cleanly with readable labels and permission text', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await preview(page);
  const form = page.locator('.settings-form');
  const label = page.locator('label[for=theme-select]');
  const permission = page.locator('.permission-status-text');
  await expect(form).toHaveCSS('background-color', 'rgb(22, 32, 50)');
  await expect(page.locator('.settings-footer')).toHaveCSS('border-top-color', 'rgb(43, 57, 80)');
  for (const [token, value] of Object.entries({
    '--surface-color': '#162032',
    '--border-color': '#2b3950',
    '--text-primary': '#f8fafc',
    '--accent-color': '#a855f7',
  })) {
    await expect(page.locator('html')).toHaveCSS(token, value);
  }
  await expect(label).toHaveCSS('color', 'rgb(248, 250, 252)');
  await expect(label).toHaveCSS('text-shadow', 'none');
  await expect(permission).toHaveCSS('color', 'rgb(248, 250, 252)');
  await expect(permission).toContainText('通知');
  await expect(page.locator('#theme-select option').nth(1)).toHaveText('夕映えリング');
  await page.selectOption('#language-select', 'zh-TW');
  await expect(permission).toContainText('通知');
  await expect(page.locator('#theme-select option').nth(1)).toHaveText('霞光環');
});

test('saving only reminder preferences settles an overdue web period first', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem(
      'tempus_ring_preferences',
      JSON.stringify({ workDuration: 60, soundEnabled: false, language: 'en' })
    );
  });
  await page.addInitScript(() => {
    class NotificationStub extends EventTarget {
      static permission = 'granted';
      constructor(title: string) {
        super();
        document.documentElement.dataset.sent = title;
      }
      close() {}
    }
    Object.defineProperty(window, 'Notification', { value: NotificationStub, configurable: true });
  });
  await page.reload();
  await expect(page.locator('#timer-display')).toHaveText('01:00');
  await page.click('#start-btn');
  await page.click('#settings-button');
  await page.uncheck('#notifications-enabled');
  await page.evaluate(() => {
    const now = performance.now.bind(performance);
    performance.now = () => now() + 61000;
    document.querySelector<HTMLButtonElement>('.settings-btn-primary')!.click();
  });
  await expect(page.locator('html')).toHaveAttribute('data-sent', 'Work Session Complete!');
  await expect(page.locator('[data-phase=short_break][data-status=waiting]')).toHaveCount(1);
  expect(await page.evaluate(() =>
    JSON.parse(localStorage.getItem('tempus_ring_preferences')!).notificationsEnabled
  )).toBe(false);
});

test('the editor enforces minute and cycle limits and saves seconds', async ({ page }) => {
  await page.click('#settings-button');
  const work = page.locator('#work-duration');
  const rounds = page.locator('#sessions-until-long-break');
  await work.fill('121');
  await expect(work).toHaveJSProperty('max', '120');
  await page.click('.settings-btn-primary');
  await expect(page.locator('html')).not.toHaveAttribute('data-writes', /.+/);
  await work.fill('120');
  await rounds.fill('11');
  await page.click('.settings-btn-primary');
  await expect(page.locator('html')).not.toHaveAttribute('data-writes', /.+/);
  await rounds.fill('10');
  await page.click('.settings-btn-primary');
  await expect(page.locator('html')).toHaveAttribute('data-writes', '1');
  await page.reload();
  await expect(page.locator('#timer-display')).toHaveText('120:00');
  await expect(page.locator('.timer-dot')).toHaveCount(10);
});
