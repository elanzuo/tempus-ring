import { invoke } from '@tauri-apps/api/core';
import { afterEach, expect, it, vi } from 'vitest';
import { defaults } from '../src/services/settings-validation';
import { decodeStatistic } from '../src/services/statistics-storage';
import { StatisticsService } from '../src/services/statistics-service';
import { PreferenceStore, desktopPreferences } from '../src/services/preference-store';
import { StorageService, desktopStorage, webStorage } from '../src/services/storage-service';
import { TimerPhase } from '../src/types/timer-types';
import backupCases from './backup-preferences.json';
import backups from './statistics-backups.json';
import intervals from './statistics-intervals.json';
import record from './statistics-record.json';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const web = new StorageService(webStorage);
const desktop = new StorageService(desktopStorage);
const key = 'tempus_ring_stat_2024-02-29';
const entry = decodeStatistic(record.web);

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
});

it('reads the native representation and writes a payload accepted by Rust', async () => {
  vi.mocked(invoke).mockResolvedValueOnce([record.native]);
  expect(await desktop.loadStatistics(entry.date, entry.date)).toEqual([record.web]);
  expect(invoke).toHaveBeenCalledWith('load_statistics', {
    fromDate: entry.date,
    toDate: entry.date,
  });
  await desktop.saveStatistic(entry);
  expect(invoke).toHaveBeenLastCalledWith('commit_statistics', {
    records: [record.web],
    expected: null,
  });
});

it('never reads, changes or clears browser copies after native errors', async () => {
  localStorage.setItem(key, 'untouched');
  vi.mocked(invoke).mockRejectedValue(new Error('disk unavailable'));
  await expect(desktop.saveStatistic(entry)).rejects.toThrow();
  await expect(desktop.loadStatistics()).rejects.toThrow();
  await expect(desktop.clearStatistics()).rejects.toThrow();
  await expect(desktop.getStorageSize()).rejects.toThrow();
  expect(localStorage.getItem(key)).toBe('untouched');
});

it('round trips browser records in date order and clears statistics only', async () => {
  await web.savePreferences(defaults('en'));
  await web.saveStatistic({ ...entry, date: '2024-03-01' });
  await web.saveStatistic(entry);
  expect((await web.loadStatistics()).map((r) => r.date)).toEqual(['2024-02-29', '2024-03-01']);
  expect(await web.loadStatistics(entry.date, entry.date)).toEqual([record.web]);
  const backup = await web.exportData();
  await web.clearStatistics();
  expect(await web.loadStatistics()).toEqual([]);
  expect(localStorage.length).toBe(1);
  await web.importData(backup);
  expect(await web.exportData()).toEqual(backup);
  expect((await web.getStorageSize()).localStorageSize).toBeGreaterThan(0);
  expect(invoke).not.toHaveBeenCalled();
});

it('rejects invalid batches before replacing any saved data', async () => {
  await web.savePreferences(defaults('en'));
  await expect(
    web.importData({
      preferences: defaults('ja'),
      statistics: [entry, { ...entry, date: '2025-02-29' }],
    })
  ).rejects.toThrow();
  expect((await web.loadPreferences()).language).toBe('en');
  expect(localStorage.getItem(key)).toBeNull();
});

it('does not silently omit damaged days from exports', async () => {
  localStorage.setItem(key, '{');
  await expect(web.exportData()).rejects.toThrow(/2024-02-29/);
  expect(localStorage.getItem(key)).toBe('{');
});

it('keeps the first and last UTC dates in a month without counting adjacent days', async () => {
  vi.useFakeTimers();
  const service = StatisticsService.getInstance(web);
  for (const date of ['2024-01-31', '2024-02-01', '2024-02-29', '2024-03-01']) {
    vi.setSystemTime(new Date(date + 'T23:58:00Z'));
    service.startSession(TimerPhase.WORK);
    vi.advanceTimersByTime(60000);
    await service.completeSession(TimerPhase.WORK);
  }
  const month = await service.getMonthlyStatistics(2024, 2);
  expect(month.totalPomodoros).toBe(2);
  expect(month.totalWorkTime).toBe(120);
  expect(month.weeklyBreakdown[0]?.weekStart).toBe('2024-01-28');
  expect(month.weeklyBreakdown[month.weeklyBreakdown.length - 1]?.weekEnd).toBe('2024-03-02');
});

it('imports a native backup without repairing missing preferences or losing session fields', async () => {
  const preferences = {
    theme: 'nightfall',
    language: 'ja',
    work_duration: 65,
    short_break_duration: 9,
    long_break_duration: 900,
    sessions_until_long_break: 3,
    auto_start_breaks: true,
    auto_start_pomodoros: false,
    notifications_enabled: false,
    sound_enabled: false,
    volume: 0.3,
  };
  await web.importData({ preferences, statistics: [record.native] });
  const saved = await web.exportData();
  expect(saved.preferences).toMatchObject({
    theme: 'nightfall',
    language: 'ja',
    workDuration: 65,
    shortBreakDuration: 9,
  });
  expect(saved.statistics).toEqual([record.web]);
  await expect(web.importData({ preferences: { language: 'en' } })).rejects.toMatchObject({
    code: 'invalid',
  });
  expect(await web.exportData()).toEqual(saved);
});

it('rejects malformed session data before sending a native write', async () => {
  const sessions = [{ ...entry.sessions[0], startTime: '2025-02-29T12:00:00Z' }];
  await expect(desktop.importData({ statistics: [{ ...entry, sessions }] })).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

it('reads and clears only calendar-day keys, leaving unrelated entries untouched', async () => {
  const unrelated = ['tempus_ring_stat_notes', 'tempus_ring_stat_2025-02-29', key + '.tmp'];
  for (const name of unrelated) localStorage.setItem(name, '{');
  await web.saveStatistic(entry);
  expect((await web.exportData()).statistics).toEqual([entry]);
  localStorage.setItem(key, '{');
  await expect(web.exportData()).rejects.toThrow(/2024-02-29/);
  await web.clearStatistics();
  expect((await web.exportData()).statistics).toEqual([]);
  for (const name of unrelated) expect(localStorage.getItem(name)).toBe('{');
});

it('accepts the shared web backup including non-minute durations', async () => {
  await web.importData({ preferences: backupCases.preferences });
  expect(await web.loadPreferences()).toEqual(backupCases.preferences);
});

it('rejects positional preference arrays even when all values are valid', async () => {
  await expect(web.importData({ preferences: backupCases.positional })).rejects.toMatchObject({
    code: 'invalid',
  });
  expect(localStorage.length).toBe(0);
});

it.each(backupCases.invalidOverrides)(
  'rejects invalid backup preferences %j before any write',
  async (patch) => {
    await web.savePreferences(defaults('en'));
    await web.saveStatistic(entry);
    const before = await web.exportData();
    const data = {
      preferences: { ...backupCases.preferences, ...patch },
      statistics: [{ ...entry, completedPomodoros: 5 }],
    };
    await expect(web.importData(data)).rejects.toMatchObject({ code: 'invalid' });
    expect(await web.exportData()).toEqual(before);
    await expect(desktop.importData(data)).rejects.toMatchObject({ code: 'invalid' });
    expect(invoke).not.toHaveBeenCalled();
  }
);

it('rejects repeated days across web and native formats before any write', async () => {
  await web.savePreferences(defaults('en'));
  await web.saveStatistic(entry);
  const before = await web.exportData();
  const data = {
    preferences: defaults('ja'),
    statistics: [entry, { ...record.native, id: 'other' }],
  };
  await expect(web.importData(data)).rejects.toThrow(/2024-02-29/);
  expect(await web.exportData()).toEqual(before);
  await expect(desktop.importData(data)).rejects.toThrow(/2024-02-29/);
  expect(invoke).not.toHaveBeenCalled();
});

function backupWithSecondDay(item: unknown) {
  return {
    preferences: defaults('ja'),
    statistics: [{ ...entry, date: '2024-02-28' }, item],
  };
}

async function expectRejectedBeforeWrites(item: unknown) {
  const data = backupWithSecondDay(item);
  await expect(web.importData(data)).rejects.toThrow();
  await expect(desktop.importData(data)).rejects.toThrow();
  expect(localStorage.length).toBe(0);
  expect(invoke).not.toHaveBeenCalled();
}

it.each(intervals)(
  'compares $startTime and $endTime as instants',
  async ({ startTime, endTime, valid }) => {
    const item = {
      ...entry,
      sessions: [{ ...entry.sessions[0], startTime, endTime, completed: false }],
    };
    if (valid) {
      await web.importData(backupWithSecondDay(item));
      expect(await web.loadStatistics(entry.date, entry.date)).toEqual([item]);
    } else {
      await expectRejectedBeforeWrites(item);
      localStorage.setItem(key, JSON.stringify(item));
      await expect(web.exportData()).rejects.toThrow(/2024-02-29/);
    }
  }
);

it.each(backups)('validates statistics backups before writing: $name', async (test) => {
  const session = test.sessionArray ?? { ...entry.sessions[0], ...test.session };
  const item = test.dayArray ?? { ...entry, ...test.record, sessions: [session] };
  if (test.valid) {
    await web.importData(backupWithSecondDay(item));
    expect(await web.loadStatistics(entry.date, entry.date)).toEqual([
      { ...entry, sessions: [entry.sessions[0]] },
    ]);
  } else {
    await expectRejectedBeforeWrites(item);
  }
});

it('guards a desktop append with its original snapshot and sends restores as one batch', async () => {
  vi.mocked(invoke).mockResolvedValueOnce([record.native]).mockResolvedValueOnce(undefined);
  const service = StatisticsService.getInstance(desktop);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(entry.date + 'T16:00:00Z'));
  service.startSession(TimerPhase.WORK);
  await service.completeSession(TimerPhase.WORK);
  expect(invoke).toHaveBeenLastCalledWith('commit_statistics', {
    expected: [entry],
    records: [expect.objectContaining({ completedPomodoros: 2 })],
  });
  const records = [entry, { ...entry, date: '2024-03-01' }];
  await desktop.importData({ statistics: records });
  expect(invoke).toHaveBeenLastCalledWith('commit_statistics', { records, expected: null });
});

it('uses an empty snapshot to guard a new day and propagates a native conflict', async () => {
  vi.mocked(invoke).mockResolvedValueOnce([]).mockRejectedValueOnce('changed');
  await expect(desktop.updateStatistic(entry.date, () => entry)).rejects.toMatchObject({
    cause: 'changed',
  });
  expect(invoke).toHaveBeenLastCalledWith('commit_statistics', { records: [entry], expected: [] });
});

it('rejects a positional backup envelope before writing', async () => {
  await expect(web.importData([[entry]])).rejects.toThrow(/object/);
  expect(localStorage.length).toBe(0);
});

it.each([
  ['2024-02-29T00:00:00.000002Z', '2024-02-29T00:00:01.000001Z', 0],
  ['2024-02-29T23:59:59.999999999Z', '2024-03-01T00:00:01.999999998Z', 1],
  ['2024-02-29T01:00:00.123456789+01:00', '2024-02-29T00:00:01.123456789Z', 1],
  ['2024-02-29T02:00:00.1+02:00', '2024-02-29T00:00:01.100000001Z', 1],
  ['2024-02-29T01:00:00.000000001+01:00', '2024-02-29T00:00:01Z', 0],
  ['1969-12-31T23:59:59.999Z', '1970-01-01T00:00:00Z', 0],
])(
  'exports whole seconds from %s to %s without changing the session',
  async (startTime, endTime, duration) => {
    const date = startTime.slice(0, 10);
    const session = { startTime, endTime, type: TimerPhase.WORK, completed: true };
    await web.importData({
      statistics: [
        { ...entry, date, totalWorkTime: duration, totalBreakTime: 0, sessions: [session] },
      ],
    });
    const result = await StatisticsService.getInstance(web).exportStatistics(date, date);
    expect(result.completedSessions).toEqual([
      { ...session, id: `${date}-${startTime}`, date, duration },
    ]);
    expect(result.summary.totalWorkTime).toBe(duration);
  }
);

it.each(['save', 'restore'])(
  'keeps a later preferences-only %s after a mixed restore',
  async (mode) => {
    const other = new StorageService(webStorage);
    const first = web.importData({ preferences: defaults('ja'), statistics: [entry] });
    const preferences = defaults('zh-CN');
    const last =
      mode === 'save' ? other.savePreferences(preferences) : other.importData({ preferences });
    await Promise.all([first, last]);
    expect(await web.loadPreferences()).toEqual(preferences);
    expect(await web.loadStatistics()).toEqual([entry]);
  }
);

it('orders native preference writes across a failed mixed restore', async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce('disk')
    .mockResolvedValueOnce(undefined);
  const first = desktop.importData({ preferences: defaults('ja'), statistics: [entry] });
  const last = new PreferenceStore(desktopPreferences).savePreferences(defaults('en'));
  const results = await Promise.allSettled([first, last]);
  expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled']);
  expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
    'save_preferences',
    'commit_statistics',
    'save_preferences',
  ]);
  expect(invoke).toHaveBeenLastCalledWith('save_preferences', { preferences: defaults('en') });
});

it('keeps plain settings saves independent of a stalled statistics write', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store = new StorageService({
    ...webStorage,
    statistics: { ...webStorage.statistics, commit: () => gate },
  });
  const pending = store.saveStatistic(entry);
  try {
    await store.savePreferences(defaults('ja'));
    expect((await store.loadPreferences()).language).toBe('ja');
  } finally {
    release();
    await pending;
  }
});

it('applies consecutive mixed restores in order across wrappers in the same tab', async () => {
  const other = new StorageService(webStorage);
  const first = web.importData({ preferences: defaults('ja'), statistics: [entry] });
  const last = other.importData({
    preferences: defaults('zh-TW'),
    statistics: [{ ...entry, id: 'latest' }],
  });
  await Promise.all([first, last]);
  const backup = await web.exportData();
  expect(backup.preferences).toEqual(defaults('zh-TW'));
  expect(backup.statistics).toEqual([{ ...entry, id: 'latest' }]);
});

it('preserves an external edit even if the other tab switches back while waiting', async () => {
  const preferences = defaults('en');
  await web.savePreferences(preferences);
  const pending = web.importData({ preferences: defaults('ja'), statistics: [entry] });
  const name = 'tempus_ring_preferences';
  for (const value of [defaults('zh-TW'), preferences]) {
    const oldValue = localStorage.getItem(name);
    const newValue = JSON.stringify(value);
    localStorage.setItem(name, newValue);
    window.dispatchEvent(
      new StorageEvent('storage', { key: name, storageArea: localStorage, oldValue, newValue })
    );
  }
  await pending;
  expect(await web.loadPreferences()).toEqual(preferences);
  expect(await web.loadStatistics()).toEqual([entry]);
});

it('does not cancel a mixed restore for unrelated storage changes', async () => {
  const preferences = defaults('ja');
  const pending = web.importData({ preferences, statistics: [entry] });
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'unrelated', storageArea: localStorage })
  );
  await pending;
  expect(await web.loadPreferences()).toEqual(preferences);
});

it('releases the preference watcher after a failed mixed restore', async () => {
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  const write = vi.spyOn(webStorage.statistics, 'commit').mockRejectedValueOnce(new Error('disk'));
  try {
    await expect(
      web.importData({ preferences: defaults('ja'), statistics: [entry] })
    ).rejects.toThrow();
    const watcher = add.mock.calls.find(([event]) => event === 'storage')?.[1];
    expect(watcher).toBeDefined();
    expect(remove).toHaveBeenCalledWith('storage', watcher);
  } finally {
    add.mockRestore();
    remove.mockRestore();
    write.mockRestore();
  }
});

it('keeps mixed -> save -> mixed restores in order within the same tab', async () => {
  const other = new StorageService(webStorage);
  const first = web.importData({ preferences: defaults('ja'), statistics: [entry] });
  const middle = other.savePreferences(defaults('zh-CN'));
  const last = web.importData({
    preferences: defaults('zh-TW'),
    statistics: [{ ...entry, id: 'third' }],
  });
  await Promise.all([first, middle, last]);
  const backup = await web.exportData();
  expect(backup.preferences).toEqual(defaults('zh-TW'));
  expect(backup.statistics).toEqual([{ ...entry, id: 'third' }]);
});

it('distinguishes lock-ordered mixed transitions from external raw edits and same-value saves', async () => {
  const initial = defaults('zh-CN');
  const restored = defaults('ja');
  await web.savePreferences(initial);
  const initialRaw = localStorage.getItem('tempus_ring_preferences') ?? '';
  const editToken = (JSON.parse(initialRaw) as { _edit?: string })._edit ?? null;
  expect(editToken).toBeTruthy();
  const restoredRaw = JSON.stringify({ ...restored, _edit: editToken });

  const watchMixed = webStorage.watchPreferences?.();
  expect(watchMixed).toBeDefined();
  try {
    localStorage.setItem('tempus_ring_preferences', restoredRaw);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'tempus_ring_preferences',
        storageArea: localStorage,
        oldValue: initialRaw,
        newValue: restoredRaw,
      })
    );
    expect(watchMixed?.changed([{ from: initialRaw, to: restoredRaw, editToken }])).toBe(false);
    expect(watchMixed?.changed([])).toBe(true);
    // An unrelated raw edit after the mixed transition must still be detected.
    const revertedRaw = JSON.stringify({ ...initial, _edit: editToken });
    localStorage.setItem('tempus_ring_preferences', revertedRaw);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'tempus_ring_preferences',
        storageArea: localStorage,
        oldValue: restoredRaw,
        newValue: revertedRaw,
      })
    );
    expect(watchMixed?.changed([{ from: initialRaw, to: restoredRaw, editToken }])).toBe(true);
  } finally {
    watchMixed?.stop();
  }

  const watchSameValue = webStorage.watchPreferences?.();
  try {
    const beforeSame = localStorage.getItem('tempus_ring_preferences');
    const sameValueRotated = JSON.stringify({ ...initial, _edit: 'explicit-same-value-save' });
    localStorage.setItem('tempus_ring_preferences', sameValueRotated);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'tempus_ring_preferences',
        storageArea: localStorage,
        oldValue: beforeSame,
        newValue: sameValueRotated,
      })
    );
    expect(watchSameValue?.changed([])).toBe(true);
  } finally {
    watchSameValue?.stop();
  }
});

it('keeps the native comparison snapshot intact during in-place session edits', async () => {
  vi.mocked(invoke).mockResolvedValueOnce([record.native]).mockResolvedValueOnce(undefined);
  await desktop.updateStatistic(entry.date, (previous) => {
    if (!previous?.sessions[0]) throw new Error('Expected a saved session');
    previous.sessions[0].completed = false;
    return previous;
  });
  expect(invoke).toHaveBeenLastCalledWith('commit_statistics', {
    expected: [entry],
    records: [
      { ...entry, sessions: [{ ...entry.sessions[0], completed: false }, entry.sessions[1]] },
    ],
  });
});
