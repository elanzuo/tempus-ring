import { expect, type Page } from '@playwright/test';

export type RevisionFaultMode = 'always' | 'when-present' | 'once-when-present' | 'on-second';

export interface StorageFaultOptions {
  failRevision: RevisionFaultMode;
  revisionError?: string;
  failRecordKey?: string;
  recordError?: string;
  captureWarnings?: boolean;
}

export interface StorageFaultStats {
  failures: number;
  writes: number;
  markerWrites: number;
  warnings: string[];
}

interface InstalledStorageFault {
  restore(): StorageFaultStats;
}

declare global {
  interface Window {
    __tempusStorageFault?: InstalledStorageFault;
  }
}

/**
 * Install a deterministic `Storage.prototype.setItem` fault injector in a Playwright page.
 * Call `restore()` in a `finally` block to restore storage/console and collect counts.
 */
export async function installStorageSetItemFault(
  page: Page,
  options: StorageFaultOptions
): Promise<{ restore(): Promise<StorageFaultStats> }> {
  await page.evaluate((opts) => {
    const revisionKey = 'tempus_ring_statistics_revision';
    const originalSetItem = Storage.prototype.setItem;
    const originalWarn = console.warn;
    const warnings: string[] = [];
    let failures = 0;
    let writes = 0;
    let markerWrites = 0;
    let failedOnce = false;

    if (opts.captureWarnings) {
      console.warn = (error: Error & { cause?: Error }) => {
        warnings.push(`${error.name}:${error.cause?.message}`);
      };
    }

    Storage.prototype.setItem = function (name, value) {
      if (name === revisionKey) {
        markerWrites++;
        const present = localStorage.getItem(revisionKey) !== null;
        const shouldFail =
          opts.failRevision === 'always' ||
          (opts.failRevision === 'when-present' && present) ||
          (opts.failRevision === 'once-when-present' && present && !failedOnce) ||
          (opts.failRevision === 'on-second' && markerWrites === 2);
        if (shouldFail) {
          failedOnce = true;
          failures++;
          throw new Error(opts.revisionError ?? 'publish');
        }
      }
      if (opts.failRecordKey && name === opts.failRecordKey) {
        throw new Error(opts.recordError ?? 'record');
      }
      if (name.startsWith('tempus_ring_stat_')) {
        writes++;
      }
      originalSetItem.call(this, name, value);
    };

    window.__tempusStorageFault = {
      restore() {
        Storage.prototype.setItem = originalSetItem;
        if (opts.captureWarnings) console.warn = originalWarn;
        delete window.__tempusStorageFault;
        return { failures, writes, markerWrites, warnings };
      },
    };
  }, options);

  return {
    restore: () =>
      page.evaluate(() => {
        const active = window.__tempusStorageFault;
        if (!active) throw new Error('Storage fault injector is not installed');
        return active.restore();
      }),
  };
}

/**
 * Hold the cross-tab statistics Web Lock in `page` until `release()` is called.
 */
export async function holdStatisticsLock(page: Page) {
  const held = page.evaluate(async () => {
    await navigator.locks.request('tempus-ring:statistics', async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener('tempus-release-lock', () => resolve(), { once: true });
        document.documentElement.dataset.holdingLock = 'true';
      });
    });
  });
  await expect(page.locator('html')).toHaveAttribute('data-holding-lock', 'true');
  return {
    async release() {
      await page.evaluate(() => {
        delete document.documentElement.dataset.holdingLock;
        window.dispatchEvent(new Event('tempus-release-lock'));
      });
      await held;
    },
    async pendingCount() {
      return page.evaluate(async () => {
        const state = await navigator.locks.query();
        return (state.pending ?? []).filter((lock) => lock.name === 'tempus-ring:statistics')
          .length;
      });
    },
  };
}

export interface MixedBackupSpec {
  date: string;
  language: string;
  workDuration?: number;
  id: string;
  sessionStart: string;
  sessionEnd: string;
}

/** Import a mixed backup with one completed work session in `page`. */
export function importMixedBackup(page: Page, spec: MixedBackupSpec) {
  return page.evaluate(async (input) => {
    const path = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(path);
    const store = new StorageService(webStorage);
    const base = await store.loadPreferences();
    await store.importData({
      preferences: {
        ...base,
        language: input.language,
        ...(input.workDuration === undefined ? {} : { workDuration: input.workDuration }),
      },
      statistics: [
        {
          id: input.id,
          date: input.date,
          completedPomodoros: 1,
          totalWorkTime: 1500,
          totalBreakTime: 0,
          sessions: [
            {
              startTime: input.sessionStart,
              endTime: input.sessionEnd,
              type: 'work',
              completed: true,
            },
          ],
        },
      ],
    });
  }, spec);
}

/** Read persisted preferences and a single statistics day from `page`. */
export function readPersistedDay(page: Page, day: string) {
  return page.evaluate(async (date) => {
    const path = '/src/services/storage-service.ts';
    const { StorageService, webStorage }: typeof import('../../src/services/storage-service') =
      await import(path);
    const store = new StorageService(webStorage);
    const [preferences, statistics] = await Promise.all([
      store.loadPreferences(),
      store.loadStatistics(date, date),
    ]);
    return {
      language: preferences.language,
      workDuration: preferences.workDuration,
      recordCount: statistics.length,
      sessionCount: statistics[0]?.sessions.length ?? 0,
      recordId: statistics[0]?.id,
      sessionStart: statistics[0]?.sessions[0]?.startTime,
    };
  }, day);
}
