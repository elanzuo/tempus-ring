import { expect, test } from '@playwright/test';
import { installStorageSetItemFault } from './statistics-helpers';

test('consecutive sessions, clear, and rewrite survive persistent marker publication failures', async ({
  page,
}) => {
  await page.goto('/');
  const fault = await installStorageSetItemFault(page, { failRevision: 'when-present' });
  let result: {
    phases: string[];
    completed: number;
    afterClear: unknown[];
    afterRewrite: string[];
  };
  let stats: Awaited<ReturnType<typeof fault.restore>>;
  try {
    result = await page.evaluate(async () => {
      const load = (name: string) => import('/src/services/' + name + '.ts');
      const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
        await load('storage-service');
      const { StatisticsService }: typeof import('../../src/services/statistics-service') =
        await load('statistics-service');
      const types = '/src/types/timer-types.ts';
      const { TimerPhase }: typeof import('../../src/types/timer-types') = await import(types);
      const store = new StorageService(webStorage);
      const service = StatisticsService.getInstance(store);
      for (const phase of [TimerPhase.WORK, TimerPhase.SHORT_BREAK, TimerPhase.WORK]) {
        service.startSession(phase);
        await service.completeSession(phase);
      }
      const rows = await store.loadStatistics();
      await service.clearAllStatistics();
      const afterClear = await store.loadStatistics();
      service.startSession(TimerPhase.WORK);
      await service.completeSession(TimerPhase.WORK);
      const rewritten = await store.loadStatistics();
      return {
        phases: rows.flatMap((row) => row.sessions.map((session) => session.type)),
        completed: rows.reduce((count, row) => count + row.completedPomodoros, 0),
        afterClear,
        afterRewrite: rewritten.flatMap((row) => row.sessions.map((session) => session.type)),
      };
    });
  } finally {
    stats = await fault.restore();
  }
  expect(stats.failures).toBeGreaterThanOrEqual(4);
  expect(stats.writes).toBe(4);
  expect(result.phases).toEqual(['work', 'short_break', 'work']);
  expect(result.completed).toBe(2);
  expect(result.afterClear).toEqual([]);
  expect(result.afterRewrite).toEqual(['work']);
});

test('another tab can append after one transient marker failure without replaying the first write', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await Promise.all([page.goto('/'), other.goto('/')]);
  const fault = await installStorageSetItemFault(page, { failRevision: 'once-when-present' });
  let firstCount: number | undefined;
  let stats: Awaited<ReturnType<typeof fault.restore>>;
  try {
    firstCount = await page.evaluate(async () => {
      const path = '/src/services/storage-service.ts';
      const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
        await import(path);
      const store = new StorageService(webStorage);
      const date = '2024-02-29';
      await store.updateStatistic(date, (previous) => ({
        id: 'one',
        date,
        completedPomodoros: (previous?.completedPomodoros ?? 0) + 1,
        totalWorkTime: 0,
        totalBreakTime: 0,
        sessions: [],
      }));
      return (await store.loadStatistics())[0]?.completedPomodoros;
    });
  } finally {
    stats = await fault.restore();
  }
  expect(stats.failures).toBe(1);
  expect(stats.writes).toBe(1);
  expect(firstCount).toBe(1);

  const secondCount = await other.evaluate(async () => {
    const path = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(path);
    const store = new StorageService(webStorage);
    const date = '2024-02-29';
    await store.updateStatistic(date, (previous) => ({
      id: 'one',
      date,
      completedPomodoros: (previous?.completedPomodoros ?? 0) + 1,
      totalWorkTime: 0,
      totalBreakTime: 0,
      sessions: [],
    }));
    return (await store.loadStatistics())[0]?.completedPomodoros;
  });
  expect(secondCount).toBe(2);
});

test('another tab rejects a stale write under persistent marker failure and succeeds on retry', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await Promise.all([page.goto('/'), other.goto('/')]);
  const date = '2024-02-29';

  const fault = await installStorageSetItemFault(page, { failRevision: 'when-present' });
  let stats: Awaited<ReturnType<typeof fault.restore>>;
  try {
    await page.evaluate(async (day) => {
      const path = '/src/services/storage-service.ts';
      const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
        await import(path);
      const store = new StorageService(webStorage);
      await store.updateStatistic(day, () => ({
        id: 'origin',
        date: day,
        completedPomodoros: 1,
        totalWorkTime: 1500,
        totalBreakTime: 0,
        sessions: [
          {
            startTime: '2024-02-29T08:00:00Z',
            endTime: '2024-02-29T08:25:00Z',
            type: 'work',
            completed: true,
          },
        ],
      }));
    }, date);
  } finally {
    stats = await fault.restore();
  }
  expect(stats.failures).toBeGreaterThanOrEqual(1);
  expect(stats.writes).toBe(1);

  const outcome = await other.evaluate(async (day) => {
    const path = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(path);
    const store = new StorageService(webStorage);
    const appendSecond = () =>
      store.updateStatistic(day, (previous) => ({
        id: previous?.id ?? 'fallback',
        date: day,
        completedPomodoros: (previous?.completedPomodoros ?? 0) + 1,
        totalWorkTime: (previous?.totalWorkTime ?? 0) + 1500,
        totalBreakTime: previous?.totalBreakTime ?? 0,
        sessions: [
          ...(previous?.sessions ?? []),
          {
            startTime: '2024-02-29T09:00:00Z',
            endTime: '2024-02-29T09:25:00Z',
            type: 'work',
            completed: true,
          },
        ],
      }));

    const firstAttempt = await appendSecond().then(
      () => null,
      (error: Error) => [error.name, error.message]
    );
    const afterRejection = await store.loadStatistics(day, day);
    await appendSecond();
    const afterRetry = await store.loadStatistics(day, day);
    return {
      firstAttempt,
      rejectedPomodoros: afterRejection[0]?.completedPomodoros,
      rejectedSessions: afterRejection[0]?.sessions.map((session) => session.startTime),
      retriedPomodoros: afterRetry[0]?.completedPomodoros,
      retriedSessions: afterRetry[0]?.sessions.map((session) => session.startTime),
    };
  }, date);

  expect(outcome.firstAttempt).toEqual([
    'StatisticsStorageError',
    'Statistics changed in another tab. Retry the operation.',
  ]);
  expect(outcome.rejectedPomodoros).toBe(1);
  expect(outcome.rejectedSessions).toEqual(['2024-02-29T08:00:00Z']);
  expect(outcome.retriedPomodoros).toBe(2);
  expect(outcome.retriedSessions).toEqual(['2024-02-29T08:00:00Z', '2024-02-29T09:00:00Z']);
});

test('a changed marker invalidates local recovery even after a known publication failure', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const path = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(path);
    const store = new StorageService(webStorage);
    await store.saveStatistic({
      id: 'first',
      date: '2024-02-29',
      completedPomodoros: 0,
      totalWorkTime: 0,
      totalBreakTime: 0,
      sessions: [],
    });
  });

  const fault = await installStorageSetItemFault(page, { failRevision: 'always' });
  let stats: Awaited<ReturnType<typeof fault.restore>>;
  try {
    await page.evaluate(async () => {
      const path = '/src/services/storage-service.ts';
      const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
        await import(path);
      const store = new StorageService(webStorage);
      await store.saveStatistic({
        id: 'latest',
        date: '2024-02-29',
        completedPomodoros: 0,
        totalWorkTime: 0,
        totalBreakTime: 0,
        sessions: [],
      });
    });
  } finally {
    stats = await fault.restore();
  }
  expect(stats.failures).toBeGreaterThanOrEqual(1);
  expect(stats.writes).toBe(1);

  const result = await page.evaluate(async () => {
    const path = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(path);
    const store = new StorageService(webStorage);
    localStorage.setItem('tempus_ring_statistics_revision', 'unexpected');
    const rejected = await store.clearStatistics().then(
      () => false,
      () => true
    );
    const before = (await store.loadStatistics())[0]?.id;
    await store.clearStatistics();
    return { rejected, before, after: await store.loadStatistics() };
  });
  expect(result).toEqual({ rejected: true, before: 'latest', after: [] });
});
