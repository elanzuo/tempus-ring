import { expect, test } from '@playwright/test';

test('100 previews and cancellations preserve complete dials and release observers', async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' ||
      (message.type() === 'warning' && /tick|renderer|layout/i.test(message.text()))
    )
      errors.push(message.text());
  });
  await page.addInitScript(() => {
    const observed = new Set<Element>();
    const update = () => {
      document.documentElement.dataset.observed = String(observed.size);
    };
    window.ResizeObserver = class extends ResizeObserver {
      private nodes = new Set<Element>();
      override observe(node: Element, options?: ResizeObserverOptions) {
        super.observe(node, options);
        if (node.classList.contains('timer-container')) {
          this.nodes.add(node);
          observed.add(node);
          update();
        }
      }
      override unobserve(node: Element) {
        super.unobserve(node);
        this.nodes.delete(node);
        observed.delete(node);
        update();
      }
      override disconnect() {
        super.disconnect();
        for (const node of this.nodes) observed.delete(node);
        this.nodes.clear();
        update();
      }
    };
  });
  await page.goto('/');
  await expect(page.locator('#start-btn')).toBeEnabled();
  await page.evaluate(async () => {
    const get = (s: string) => document.querySelector<HTMLElement>(s)!;
    const wait = async (check: () => boolean) => {
      for (let i = 0; i < 150; i++) {
        if (check()) return;
        await new Promise(requestAnimationFrame);
      }
      throw new Error('Dial did not settle');
    };
    const root = document.documentElement;
    let peak = 0;
    let candidates = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('timer-face-preview'))
            candidates++;
        }
        peak = Math.max(peak, candidates);
        for (const node of record.removedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('timer-face-preview'))
            candidates--;
        }
      }
    });
    observer.observe(document.body, { childList: true });
    const verify = (name: string) => {
      const ids = Array.from(document.querySelectorAll('[id]'), (node) => node.id);
      if (new Set(ids).size !== ids.length) throw new Error('Duplicate IDs');
      if (document.querySelector('.timer-face-preview') || root.dataset.observed !== '1')
        throw new Error('Unreleased candidate or observation');
      const ticks = document.querySelectorAll(`#timer-renderer .${name}-tick`);
      if (ticks.length !== 100) throw new Error(`${name}: ${ticks.length} ticks`);
      const dial = get(`.${name}-clock-face`).getBoundingClientRect();
      for (const [i, tick] of ticks.entries()) {
        const rect = tick.getBoundingClientRect();
        const dx = rect.x + rect.width / 2 - dial.x - dial.width / 2;
        const dy = rect.y + rect.height / 2 - dial.y - dial.height / 2;
        const angle = (i * Math.PI) / 50;
        if (
          Math.hypot(dx, dy) < dial.width * 0.4 ||
          Math.abs(dx * Math.cos(angle) + dy * Math.sin(angle)) > 2
        ) {
          throw new Error(`${name} tick ${i} at ${dx},${dy}`);
        }
      }
    };
    verify('cloudlight');
    for (let i = 0; i < 100; i++) {
      get('#settings-button').click();
      const name = i % 2 ? 'nightfall' : 'dawn-dusk';
      const select = get('#theme-select') as HTMLSelectElement;
      select.value = name;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(() => root.classList.contains('theme-' + name));
      verify(name);
      get('.settings-close-btn').click();
      await wait(() => get('#settings-panel').classList.contains('hidden'));
      verify('cloudlight');
    }
    observer.disconnect();
    if (peak !== 1 || candidates !== 0) throw new Error('Unexpected candidate ownership');
    window.dispatchEvent(new Event('beforeunload'));
    if (
      root.dataset.observed !== '0' ||
      document.querySelector('#timer-renderer,.timer-face-preview')
    )
      throw new Error('Clock resources survived teardown');
  });
  expect(errors).toEqual([]);
});

test('digital controls survive an unavailable saved and default dial, then retry without writes', async ({
  page,
}) => {
  const preferences = JSON.stringify({ theme: 'nightfall', workDuration: 2400 });
  await page.addInitScript(
    (value) => localStorage.setItem('tempus_ring_preferences', value),
    preferences
  );
  await page.route(/(nightfall|cloudlight)\.css/, (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('#timer-display')).toHaveText('40:00');
  await page.click('#start-btn');
  await page.click('#pause-btn');
  await expect(page.locator('#timer-renderer')).toHaveCount(0);
  await page.unrouteAll();
  await page.click('#settings-button');
  await expect(page.locator('#work-duration')).toBeEnabled();
  await page.click('.settings-reapply');
  await expect(page.locator('.settings-recovery')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('.nightfall-tick')).toHaveCount(100);
  await expect(page.locator('[data-status=paused]')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tempus_ring_preferences'))).toBe(
    preferences
  );
});

test('rapid preview while paused and during a break never replays work progress', async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() =>
    localStorage.setItem(
      'tempus_ring_preferences',
      JSON.stringify({ workDuration: 10, soundEnabled: false, notificationsEnabled: false })
    )
  );
  await page.goto('/');
  await page.click('#start-btn');
  await page.clock.fastForward(3000);
  await page.click('#pause-btn');
  const rotation = () =>
    page
      .locator('#timer-renderer [data-animation-state]')
      .evaluate((node) => getComputedStyle(node).getPropertyValue('--rotation'));
  const start = await rotation();
  await page.click('#settings-button');
  await page.locator('#theme-select').evaluate((node: HTMLSelectElement) => {
    for (const theme of ['nightfall', 'cloudlight', 'dawn-dusk']) {
      node.value = theme;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await expect(page.locator('.dawn-dusk-tick')).toHaveCount(100);
  expect(await rotation()).toBe(start);
  await page.keyboard.press('Escape');
  await page.click('#start-btn');
  await page.clock.fastForward(11000);
  await page.click('#settings-button');
  await page.selectOption('#theme-select', 'nightfall');
  await expect(page.locator('.nightfall-tick')).toHaveCount(100);
  await expect(page.locator('[data-phase=short_break]')).toBeVisible();
  expect(await rotation()).toBe('0deg');
});

test('theme changes preserve the same working timer controls', async ({ page }) => {
  await page.goto('/');
  const controls = page.locator('#control-panel button');
  await expect(controls).toHaveCount(3);
  const original = await controls.elementHandles();
  for (const name of ['dawn-dusk', 'nightfall', 'cloudlight']) {
    await page.click('.button--theme');
    await expect(page.locator('html')).toHaveClass(`theme-${name}`);
    await expect(page.locator(`#timer-renderer .${name}-tick`)).toHaveCount(100);
    await expect(controls).toHaveCount(3);
    for (const button of original) {
      expect(await button.evaluate((node) => node.isConnected)).toBe(true);
    }
    await page.click('#start-btn');
    await page.click('#pause-btn');
    await expect(page.locator('[data-status=paused]')).toBeVisible();
    await page.click('#start-btn');
    await expect(page.locator('[data-status=running]')).toBeVisible();
    await page.click('#reset-btn');
    await expect(page.locator('#reset-btn')).toBeDisabled();
  }
});
