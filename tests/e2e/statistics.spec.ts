import { expect, test } from '@playwright/test';
import {
  holdStatisticsLock,
  importMixedBackup,
  installStorageSetItemFault,
  readPersistedDay,
} from './statistics-helpers';

test('two tabs append to a shared day without overwriting sessions', async ({ page, context }) => {
  const other = await context.newPage();
  const pages = [page, other];
  await Promise.all(pages.map((tab) => tab.goto('/')));
  await Promise.all(
    pages.map((tab, index) =>
      tab.evaluate(async (index) => {
        const load = (name: string) => import('/src/services/' + name + '.ts');
        const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
          await load('storage-service');
        const { StatisticsService }: typeof import('../../src/services/statistics-service') =
          await load('statistics-service');
        const types = '/src/types/timer-types.ts';
        const { TimerPhase }: typeof import('../../src/types/timer-types') = await import(types);
        const service = StatisticsService.getInstance(new StorageService(webStorage));
        const phase = index === 0 ? TimerPhase.WORK : TimerPhase.SHORT_BREAK;
        for (let i = 0; i < 10; i++) {
          service.startSession(phase);
          await service.completeSession(phase);
        }
      }, index)
    )
  );
  for (const tab of pages) {
    await expect
      .poll(() =>
        tab.evaluate(() => {
          const keys = Object.keys(localStorage).filter((key) =>
            key.startsWith('tempus_ring_stat_')
          );
          const counts = { work: 0, short_break: 0 };
          for (const key of keys) {
            const row: import('../../src/types/statistics-types').TimerStatistic = JSON.parse(
              localStorage.getItem(key) ?? '{}'
            );
            for (const session of row.sessions) {
              if (session.type === 'work') counts.work++;
              if (session.type === 'short_break') counts.short_break++;
            }
          }
          return counts;
        })
      )
      .toEqual({ work: 10, short_break: 10 });
  }
});

test('a missing synchronization marker fails safely and permits a fresh retry', async ({
  page,
}) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(modulePath);
    const store = new StorageService(webStorage);
    const record = {
      id: 'one',
      date: '2024-02-29',
      completedPomodoros: 0,
      totalWorkTime: 0,
      totalBreakTime: 0,
      sessions: [],
    };
    await store.saveStatistic(record);
    localStorage.removeItem('tempus_ring_statistics_revision');
    const failure = await store.clearStatistics().then(
      () => false,
      () => true
    );
    const before = await store.loadStatistics();
    await store.clearStatistics();
    return { failure, before: before.length, after: (await store.loadStatistics()).length };
  });
  expect(result).toEqual({ failure: true, before: 1, after: 0 });
});

test('a nanosecond short of a full second stays zero after backup import', async ({ page }) => {
  await page.goto('/');
  const duration = await page.evaluate(async () => {
    const storage = '/src/services/storage-service.ts';
    const statistics = '/src/services/statistics-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(storage);
    const { StatisticsService }: typeof import('../../src/services/statistics-service') =
      await import(statistics);
    const store = new StorageService(webStorage);
    const date = '2024-02-29';
    await store.importData({
      statistics: [
        {
          id: 'one',
          date,
          completedPomodoros: 1,
          totalWorkTime: 0,
          totalBreakTime: 0,
          sessions: [
            {
              startTime: '2024-02-29T01:00:00.000000001+01:00',
              endTime: '2024-02-29T00:00:01Z',
              type: 'work',
              completed: true,
            },
          ],
        },
      ],
    });
    const result = await StatisticsService.getInstance(store).exportStatistics(date, date);
    return result.completedSessions[0]?.duration;
  });
  expect(duration).toBe(0);
});

test('full localStorage permits a first clear, a second clear and a fresh write', async ({
  page,
}) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(modulePath);
    const store = new StorageService(webStorage);
    const row = {
      id: 'old',
      date: '2024-02-29',
      completedPomodoros: 0,
      totalWorkTime: 0,
      totalBreakTime: 0,
      sessions: [],
    };
    const key = 'tempus_ring_stat_' + row.date;
    localStorage.setItem(key, JSON.stringify(row));
    localStorage.setItem('tempus_ring_preferences', '{"language":"ja"}');
    const fill = () => {
      for (let size = 1024 * 1024; size >= 1; size = Math.floor(size / 2)) {
        for (let i = 0; i < 32; i++) {
          try {
            localStorage.setItem('fill-' + localStorage.length, 'x'.repeat(size));
          } catch (error) {
            if (error instanceof DOMException && error.name === 'QuotaExceededError') break;
            throw error;
          }
        }
      }
    };
    fill();
    const failure = await store.saveStatistic(row).then(
      () => null,
      (error: Error & { cause?: Error }) => [error.name, error.cause?.name]
    );
    await store.clearStatistics();
    const cleared = localStorage.getItem(key) === null;
    fill();
    await store.clearStatistics();
    const kept = Object.keys(localStorage).some((name) => name.startsWith('fill-'));
    for (const name of Object.keys(localStorage))
      if (name.startsWith('fill-')) localStorage.removeItem(name);
    await store.saveStatistic({ ...row, id: 'new' });
    return {
      failure,
      cleared,
      kept,
      language: (await store.loadPreferences()).language,
      id: (await store.loadStatistics())[0]?.id,
    };
  });
  expect(result).toEqual({
    failure: ['StatisticsStorageError', 'QuotaExceededError'],
    cleared: true,
    kept: true,
    language: 'ja',
    id: 'new',
  });
});

test('lowercase timestamps survive a mixed restore followed by a newer setting', async ({
  page,
}) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const storage = '/src/services/storage-service.ts';
    const statistics = '/src/services/statistics-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(storage);
    const { StatisticsService }: typeof import('../../src/services/statistics-service') =
      await import(statistics);
    const store = new StorageService(webStorage);
    const prefs = await store.loadPreferences();
    const date = '2024-02-29';
    const session = {
      startTime: date + 't12:00:00.000002z',
      endTime: date + 'T12:00:01.000001z',
      type: 'work',
      completed: true,
    };
    const first = store.importData({
      preferences: { ...prefs, language: 'ja' },
      statistics: [
        {
          id: 'old',
          date,
          completedPomodoros: 1,
          totalWorkTime: 0,
          totalBreakTime: 0,
          sessions: [session],
        },
      ],
    });
    await Promise.all([first, store.savePreferences({ ...prefs, language: 'zh-CN' })]);
    const output = await StatisticsService.getInstance(store).exportStatistics(date, date);
    return {
      language: (await store.loadPreferences()).language,
      session: output.completedSessions[0],
    };
  });
  expect(result.language).toBe('zh-CN');
  expect(result.session).toMatchObject({
    startTime: '2024-02-29t12:00:00.000002z',
    endTime: '2024-02-29T12:00:01.000001z',
    duration: 0,
  });
});

for (const failRecord of [true, false]) {
  test(`a revision error preserves the ${failRecord ? 'failed' : 'successful'} write result`, async ({
    page,
  }) => {
    await page.goto('/');
    const date = '2024-02-29';
    const fault = await installStorageSetItemFault(page, {
      failRevision: 'on-second',
      failRecordKey: failRecord ? `tempus_ring_stat_${date}` : undefined,
      captureWarnings: true,
    });
    let result: { failed: (string | undefined)[] | null; rows: number };
    let stats: Awaited<ReturnType<typeof fault.restore>>;
    try {
      result = await page.evaluate(async (day) => {
        const path = '/src/services/storage-service.ts';
        const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
          await import(path);
        const store = new StorageService(webStorage);
        const failed = await store
          .saveStatistic({
            id: 'one',
            date: day,
            completedPomodoros: 0,
            totalWorkTime: 0,
            totalBreakTime: 0,
            sessions: [],
          })
          .then(
            () => null,
            (error: Error & { cause?: Error }) => [error.name, error.cause?.message]
          );
        return { failed, rows: (await store.loadStatistics()).length };
      }, date);
    } finally {
      stats = await fault.restore();
    }
    expect(result.failed).toEqual(failRecord ? ['StatisticsStorageError', 'record'] : null);
    expect(result.rows).toBe(failRecord ? 0 : 1);
    expect(stats.failures).toBe(1);
    expect(stats.warnings).toEqual(['StatisticsStorageError:publish']);
  });
}

for (const mode of ['save', 'preferences-only restore']) {
  test(`a later ${mode} in another tab wins over a blocked mixed restore`, async ({
    page,
    context,
  }) => {
    const editor = await context.newPage();
    await Promise.all([page.goto('/'), editor.goto('/')]);
    const restoring = page.evaluate(async () => {
      const path = '/src/services/storage-service.ts';
      const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
        await import(path);
      const store = new StorageService(webStorage);
      const preferences = { ...(await store.loadPreferences()), language: 'ja' };
      const date = '2024-02-29';
      const row = {
        id: 'restored',
        date,
        completedPomodoros: 0,
        totalWorkTime: 0,
        totalBreakTime: 0,
        sessions: [],
      };
      let pending: Promise<void> | undefined;
      await navigator.locks.request('tempus-ring:statistics', async () => {
        pending = store.importData({ preferences, statistics: [row] });
        await new Promise<void>((resolve) => {
          window.addEventListener('release-restore', () => resolve(), { once: true });
          document.documentElement.dataset.restoring = 'true';
        });
      });
      await pending;
      return (await store.loadStatistics())[0]?.id;
    });
    await expect(page.locator('html')).toHaveAttribute('data-restoring', 'true');
    try {
      await editor.evaluate(async (mode) => {
        const path = '/src/services/storage-service.ts';
        const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
          await import(path);
        const store = new StorageService(webStorage);
        const preferences = {
          ...(await store.loadPreferences()),
          language: 'zh-CN',
          workDuration: 2220,
        };
        if (mode === 'save') await store.savePreferences(preferences);
        else await store.importData({ preferences });
      }, mode);
    } finally {
      await page.evaluate(() => window.dispatchEvent(new Event('release-restore')));
    }
    expect(await restoring).toBe('restored');
    await editor.reload();
    await editor.click('#settings-button');
    await expect(editor.locator('#language-select')).toHaveValue('zh-CN');
    await expect(editor.locator('#work-duration')).toHaveValue('37');
  });
}

for (const order of ['A-then-B', 'B-then-A'] as const) {
  test(`queued cross-tab mixed restores keep the later backup paired (${order})`, async ({
    page,
    context,
  }) => {
    const other = await context.newPage();
    const holder = await context.newPage();
    await Promise.all([page.goto('/'), other.goto('/'), holder.goto('/')]);
    const lock = await holdStatisticsLock(holder);

    const date = '2024-02-29';
    const restoreA = { date, language: 'ja', workDuration: 1800, id: 'record-a', sessionStart: '2024-02-29T09:00:00Z', sessionEnd: '2024-02-29T09:25:00Z' };
    const restoreB = { date, language: 'zh-CN', workDuration: 2100, id: 'record-b', sessionStart: '2024-02-29T10:00:00Z', sessionEnd: '2024-02-29T10:25:00Z' };
    const [firstTab, firstData, secondTab, secondData] =
      order === 'A-then-B'
        ? [page, restoreA, other, restoreB]
        : [other, restoreB, page, restoreA];

    let firstPromise: Promise<void>;
    let secondPromise: Promise<void>;
    try {
      firstPromise = importMixedBackup(firstTab, firstData);
      await expect.poll(() => lock.pendingCount()).toBe(1);
      secondPromise = importMixedBackup(secondTab, secondData);
      await expect.poll(() => lock.pendingCount()).toBe(2);
    } finally {
      await lock.release();
    }

    await Promise.all([firstPromise, secondPromise]);

    for (const tab of [page, other]) {
      await tab.reload();
      expect(await readPersistedDay(tab, date)).toMatchObject({
        language: secondData.language,
        workDuration: secondData.workDuration,
        recordId: secondData.id,
        sessionStart: secondData.sessionStart,
      });
    }
  });
}

test('an explicit same-value save in another tab still wins over a blocked mixed restore', async ({
  page,
  context,
}) => {
  const editor = await context.newPage();
  const holder = await context.newPage();
  await Promise.all([page.goto('/'), editor.goto('/'), holder.goto('/')]);

  await editor.evaluate(async () => {
    const path = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(path);
    const store = new StorageService(webStorage);
    await store.savePreferences({ ...(await store.loadPreferences()), language: 'zh-CN' });
  });

  const date = '2024-02-29';
  const lock = await holdStatisticsLock(holder);
  let restoring: Promise<void>;
  try {
    restoring = importMixedBackup(page, {
      date,
      language: 'ja',
      id: 'same-value-test',
      sessionStart: '2024-02-29T11:00:00Z',
      sessionEnd: '2024-02-29T11:25:00Z',
    });
    await expect.poll(() => lock.pendingCount()).toBe(1);
    await editor.evaluate(async () => {
      const path = '/src/services/storage-service.ts';
      const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
        await import(path);
      const store = new StorageService(webStorage);
      await store.savePreferences(await store.loadPreferences());
    });
  } finally {
    await lock.release();
  }

  await restoring;
  await editor.reload();
  expect(await readPersistedDay(editor, date)).toMatchObject({
    language: 'zh-CN',
    recordCount: 1,
    sessionCount: 1,
    recordId: 'same-value-test',
  });
});

test('cross-tab modify-and-revert still blocks mixed restore preferences while unrelated keys do not', async ({
  page,
  context,
}) => {
  const editor = await context.newPage();
  const holder = await context.newPage();
  await Promise.all([page.goto('/'), editor.goto('/'), holder.goto('/')]);
  const date = '2024-02-29';
  const saveLanguages = (languages: string[]) =>
    editor.evaluate(async (langs) => {
      const path = '/src/services/storage-service.ts';
      const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
        await import(path);
      const store = new StorageService(webStorage);
      for (const language of langs) {
        await store.savePreferences({ ...(await store.loadPreferences()), language });
      }
    }, languages);

  await saveLanguages(['zh-CN']);

  const firstLock = await holdStatisticsLock(holder);
  let unrelatedRestore: Promise<void>;
  try {
    unrelatedRestore = importMixedBackup(page, {
      date,
      language: 'zh-TW',
      id: 'unrelated-ok',
      sessionStart: '2024-02-29T12:00:00Z',
      sessionEnd: '2024-02-29T12:25:00Z',
    });
    await expect.poll(() => firstLock.pendingCount()).toBe(1);
    await editor.evaluate(() => localStorage.setItem('unrelated_key', 'value'));
  } finally {
    await firstLock.release();
  }
  await unrelatedRestore;
  expect((await readPersistedDay(editor, date)).language).toBe('zh-TW');

  const secondLock = await holdStatisticsLock(holder);
  let revertedRestore: Promise<void>;
  try {
    revertedRestore = importMixedBackup(page, {
      date,
      language: 'ja',
      id: 'reverted-protected',
      sessionStart: '2024-02-29T13:00:00Z',
      sessionEnd: '2024-02-29T13:25:00Z',
    });
    await expect.poll(() => secondLock.pendingCount()).toBe(1);
    await saveLanguages(['en', 'zh-TW']);
  } finally {
    await secondLock.release();
  }
  await revertedRestore;
  await editor.reload();
  expect(await readPersistedDay(editor, date)).toMatchObject({
    language: 'zh-TW',
    recordId: 'reverted-protected',
  });
});
