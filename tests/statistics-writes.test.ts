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
