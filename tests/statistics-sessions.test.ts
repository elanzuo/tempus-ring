import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StatisticsService } from '../src/services/statistics-service';
import { StorageService, webStorage } from '../src/services/storage-service';
import { TimerPhase } from '../src/types/timer-types';

const { WORK, SHORT_BREAK } = TimerPhase;
const day = '2025-01-15';
let store: StorageService;
let service: StatisticsService;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(day + 'T12:00:00Z'));
  store = new StorageService(webStorage);
  service = StatisticsService.getInstance(store);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('keeps the next session active while the previous one is being saved', async () => {
  service.startSession(WORK);
  vi.advanceTimersByTime(60000);
  const first = service.completeSession(WORK);
  service.startSession(SHORT_BREAK);
  await first;
  vi.advanceTimersByTime(10000);
  await service.completeSession(SHORT_BREAK);
  const [record] = await store.loadStatistics();
  expect(record?.sessions.map((s) => s.type)).toEqual([WORK, SHORT_BREAK]);
  expect(record).toMatchObject({ totalWorkTime: 60, totalBreakTime: 10 });
});

it('serializes same-day updates and counts concurrent repeats once', async () => {
  const save = vi.spyOn(webStorage.statistics, 'commit');
  service.startSession(WORK);
  vi.advanceTimersByTime(60000);
  const one = service.completeSession(WORK);
  const duplicate = service.completeSession(WORK);
  service.startSession(SHORT_BREAK);
  vi.advanceTimersByTime(30000);
  const two = service.completeSession(SHORT_BREAK);
  await Promise.all([one, duplicate, two]);
  expect(save).toHaveBeenCalledTimes(2);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    completedPomodoros: 1,
    totalWorkTime: 60,
    totalBreakTime: 30,
    totalSessions: 2,
  });
});

it('clears after earlier writes and before subsequent completions', async () => {
  service.startSession(WORK);
  const work = service.completeSession(WORK);
  const clear = service.clearAllStatistics();
  service.startSession(SHORT_BREAK);
  const rest = service.completeSession(SHORT_BREAK);
  await Promise.all([work, clear, rest]);
  expect((await store.loadStatistics())[0]?.sessions.map((s) => s.type)).toEqual([SHORT_BREAK]);
});

it('propagates a failed write without losing a newer session or blocking its save', async () => {
  vi.spyOn(webStorage.statistics, 'commit').mockRejectedValueOnce(new Error('disk'));
  service.startSession(WORK);
  const first = service.completeSession(WORK);
  service.startSession(SHORT_BREAK);
  vi.advanceTimersByTime(4000);
  await expect(first).rejects.toMatchObject({ cause: new Error('disk') });
  await service.completeSession(SHORT_BREAK);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    totalBreakTime: 4,
    totalSessions: 1,
  });
});

it('retries a failed write with the original end time', async () => {
  vi.spyOn(webStorage.statistics, 'commit').mockRejectedValueOnce(new Error('disk'));
  service.startSession(WORK);
  vi.advanceTimersByTime(5000);
  await expect(service.completeSession(WORK)).rejects.toMatchObject({ cause: new Error('disk') });
  vi.advanceTimersByTime(10000);
  await service.completeSession(WORK);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    totalWorkTime: 5,
    totalSessions: 1,
  });
});

it('rejects a backwards clock before modifying existing totals and allows a zero-length session', async () => {
  service.startSession(WORK);
  vi.advanceTimersByTime(60000);
  await service.completeSession(WORK);
  service.startSession(WORK);
  const now = Date.now();
  vi.setSystemTime(now - 1000);
  await expect(service.completeSession(WORK)).rejects.toThrow();
  expect(await service.getDailyStatistics(day)).toMatchObject({
    totalWorkTime: 60,
    totalSessions: 1,
  });
  vi.setSystemTime(now);
  await service.completeSession(WORK);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    totalWorkTime: 60,
    totalSessions: 2,
  });
});

it('rejects a late completion from another phase without consuming the new session', async () => {
  service.startSession(SHORT_BREAK);
  await expect(service.completeSession(WORK)).rejects.toThrow(/phase/);
  vi.advanceTimersByTime(2000);
  await service.completeSession(SHORT_BREAK);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    totalBreakTime: 2,
    totalSessions: 1,
    completedPomodoros: 0,
  });
});

it('preserves call order across many completions without waiting between sessions', async () => {
  const pending = [];
  for (let i = 0; i < 40; i++) {
    const phase = i % 2 ? SHORT_BREAK : WORK;
    service.startSession(phase);
    vi.advanceTimersByTime(1000);
    pending.push(service.completeSession(phase));
  }
  await Promise.all(pending);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    totalWorkTime: 20,
    totalBreakTime: 20,
    completedPomodoros: 20,
    totalSessions: 40,
  });
});

it('serializes two independent sessions using the same backend', async () => {
  const other = StatisticsService.getInstance(new StorageService(webStorage));
  service.startSession(WORK);
  other.startSession(SHORT_BREAK);
  vi.advanceTimersByTime(4000);
  await Promise.all([service.completeSession(WORK), other.completeSession(SHORT_BREAK)]);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    totalSessions: 2,
    totalWorkTime: 4,
    totalBreakTime: 4,
  });
});

it('orders a direct clear after an earlier completion from another wrapper', async () => {
  service.startSession(WORK);
  await Promise.all([
    service.completeSession(WORK),
    new StorageService(webStorage).clearStatistics(),
  ]);
  expect(await store.loadStatistics()).toEqual([]);
});

it('orders a batch restore between earlier and later completions', async () => {
  const other = new StorageService(webStorage);
  const record = {
    id: 'restored',
    date: day,
    completedPomodoros: 5,
    totalWorkTime: 50,
    totalBreakTime: 0,
    sessions: [],
  };
  service.startSession(WORK);
  const before = service.completeSession(WORK);
  const restore = other.importData({ statistics: [{ ...record, date: '2025-01-14' }, record] });
  service.startSession(SHORT_BREAK);
  vi.advanceTimersByTime(7000);
  await Promise.all([before, restore, service.completeSession(SHORT_BREAK)]);
  expect(await service.getDailyStatistics(day)).toMatchObject({
    completedPomodoros: 5,
    totalWorkTime: 50,
    totalBreakTime: 7,
    totalSessions: 1,
  });
});

it('orders a direct replacement after a pending completion', async () => {
  service.startSession(WORK);
  const record = {
    id: 'replacement',
    date: day,
    completedPomodoros: 2,
    totalWorkTime: 60,
    totalBreakTime: 0,
    sessions: [],
  };
  await Promise.all([
    service.completeSession(WORK),
    new StorageService(webStorage).saveStatistic(record),
  ]);
  expect(await store.loadStatistics()).toEqual([record]);
});

it('counts the same whole seconds when completing and exporting a live session', async () => {
  vi.setSystemTime(new Date(day + 'T12:00:00.999Z'));
  service.startSession(WORK);
  vi.advanceTimersByTime(1999);
  await service.completeSession(WORK);
  const result = await service.exportStatistics(day, day);
  expect(result.summary.totalWorkTime).toBe(1);
  expect(result.completedSessions[0]?.duration).toBe(1);
});
