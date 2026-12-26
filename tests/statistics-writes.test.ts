import { afterEach, expect, it, vi } from 'vitest';
import { defaults } from '../src/services/settings-validation';
import { decodeStatistic, StatisticsStorageError } from '../src/services/statistics-storage';
import { StorageService, webStorage } from '../src/services/storage-service';
import record from './statistics-record.json';

const store = new StorageService(webStorage);
const entry = decodeStatistic(record.web);
const denied = new DOMException('Access denied', 'SecurityError');

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function expectSyncFailure(result: Promise<void>, context: RegExp) {
  await expect(result).rejects.toBeInstanceOf(StatisticsStorageError);
  await expect(result).rejects.toMatchObject({
    message: expect.stringMatching(context),
    cause: denied,
  });
}

it.each(['throw', 'reject'])(
  'keeps lock errors and unblocks the next write after a %s',
  async (mode) => {
    vi.stubGlobal('navigator', {
      locks: {
        request: () => {
          if (mode === 'throw') throw denied;
          return Promise.reject(denied);
        },
      },
    });
    await expectSyncFailure(store.saveStatistic(entry), /lock/i);
    expect(localStorage.length).toBe(0);
    vi.unstubAllGlobals();
    await store.saveStatistic(entry);
    expect(await store.loadStatistics()).toEqual([entry]);
  }
);

it('preserves a synchronous IndexedDB open failure across statistics operations', async () => {
  vi.stubGlobal('navigator', {
    locks: { request: (_name: string, run: () => Promise<void>) => run() },
  });
  vi.stubGlobal('indexedDB', {
    open: () => {
      throw denied;
    },
  });
  for (const write of [
    () => store.saveStatistic(entry),
    () => store.updateStatistic(entry.date, () => entry),
    () => store.importData({ preferences: defaults('ja'), statistics: [entry] }),
    () => store.clearStatistics(),
  ]) {
    await expectSyncFailure(write(), /open/i);
  }
  expect(localStorage.length).toBe(0);
  await store.savePreferences(defaults('en'));
  expect(await store.loadPreferences()).toEqual(defaults('en'));
});

it('keeps a wrapped web backend behind the lock for writes and mixed restores', async () => {
  const wrapped = new StorageService({ ...webStorage, statistics: { ...webStorage.statistics } });
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(denied) } });
  await expectSyncFailure(wrapped.saveStatistic(entry), /lock/i);
  await expectSyncFailure(
    wrapped.importData({ preferences: defaults('ja'), statistics: [entry] }),
    /lock/i
  );
  expect(localStorage.length).toBe(0);
});

it('serializes wrapped backends with the original store even without Web Locks', async () => {
  const wrapped = new StorageService({ ...webStorage, statistics: { ...webStorage.statistics } });
  const update = store.updateStatistic(entry.date, () => entry);
  const replacement = wrapped.saveStatistic({ ...entry, id: 'last' });
  await Promise.all([update, replacement]);
  expect(await store.loadStatistics()).toEqual([{ ...entry, id: 'last' }]);
});

it('creates and updates web days without structuredClone', async () => {
  vi.stubGlobal('structuredClone', undefined);
  await store.updateStatistic(entry.date, (previous) => {
    expect(previous).toBeUndefined();
    return entry;
  });
  await store.updateStatistic(entry.date, (previous) => {
    expect(previous).toEqual(entry);
    return { ...entry, id: 'updated' };
  });
  expect(await store.loadStatistics()).toEqual([{ ...entry, id: 'updated' }]);
});

it.each(['save', 'import'])(
  'reports the failing web day and original cause on %s',
  async (mode) => {
    const full = new DOMException('Storage full', 'QuotaExceededError');
    const first = { ...entry, date: '2024-02-28' };
    const setItem = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key,
      value
    ) {
      if (key === 'tempus_ring_stat_2024-02-29') throw full;
      setItem.call(this, key, value);
    });
    try {
      const pending =
        mode === 'save'
          ? store.saveStatistic(entry)
          : store.importData({ statistics: [first, entry] });
      await expect(pending).rejects.toBeInstanceOf(StatisticsStorageError);
      await expect(pending).rejects.toMatchObject({
        message: 'Cannot save statistics for 2024-02-29',
        cause: full,
      });
      expect(await store.loadStatistics()).toEqual(mode === 'save' ? [] : [first]);
    } finally {
      write.mockRestore();
    }
    await store.saveStatistic(entry);
    expect(await store.loadStatistics(entry.date, entry.date)).toEqual([entry]);
  }
);
