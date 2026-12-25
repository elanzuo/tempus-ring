import { invoke } from '@tauri-apps/api/core';
import type { UserPreferences } from '../types/settings-types';
import type { StatisticsBackend, TimerStatistic } from '../types/statistics-types';
import {
  desktopPreferences,
  type PreferenceBackend,
  PreferenceStore,
  webPreferences,
} from './preference-store';
import { parseImportedPreferences } from './settings-validation';
import {
  decodeStatistic,
  desktopStatistics,
  StatisticsStorageError,
  webStatistics,
} from './statistics-storage';
import { enqueue } from './statistics-writes';

interface StorageBackend extends PreferenceBackend {
  statistics: StatisticsBackend;
  nativeSize?(): Promise<number>;
}
export const webStorage: StorageBackend = { ...webPreferences, statistics: webStatistics };
export const desktopStorage: StorageBackend = {
  ...desktopPreferences,
  statistics: desktopStatistics,
  nativeSize: () => invoke('get_storage_size'),
};

export class StorageService extends PreferenceStore<StorageBackend> {
  /** Use the same backend for each operation, including errors and retries. */
  async saveStatistic(statistic: TimerStatistic): Promise<void> {
    const record = decodeStatistic(statistic);
    await enqueue(this.backend.statistics, () => this.writeRecord(record));
  }

  /** Read the latest day inside the queue so concurrent appends cannot replace each other. */
  async updateStatistic(
    day: string,
    change: (previous: TimerStatistic | undefined) => TimerStatistic
  ): Promise<void> {
    await enqueue(this.backend.statistics, async () => {
      const previous = await this.loadStatistics(day, day);
      // Keep the native comparison snapshot intact even if the callback mutates its argument.
      const current = this.backend.statistics.commit ? structuredClone(previous[0]) : previous[0];
      const record = decodeStatistic(change(current));
      if (record.date !== day) throw new StatisticsStorageError('Cannot change statistics day');
      await this.commitRecords([record], previous);
    });
  }

  private async commitRecords(records: TimerStatistic[], expected?: TimerStatistic[]) {
    const backend = this.backend.statistics;
    if (!backend.commit) {
      for (const record of records) await this.writeRecord(record);
      return;
    }
    try {
      await backend.commit(records, expected);
    } catch (error) {
      throw new StatisticsStorageError('Cannot commit statistics', error);
    }
  }

  private async writeRecord(record: TimerStatistic) {
    try {
      await this.backend.statistics.write(record);
    } catch (error) {
      throw new StatisticsStorageError(`Cannot save statistics for ${record.date}`, error);
    }
  }

  /** A failed read must not appear to be an empty history. */
  async loadStatistics(fromDate?: string, toDate?: string): Promise<TimerStatistic[]> {
    try {
      return await this.backend.statistics.read(fromDate, toDate);
    } catch (error) {
      if (error instanceof StatisticsStorageError) throw error;
      throw new StatisticsStorageError('Cannot load statistics', error);
    }
  }

  /** Clear only the selected store's statistics. */
  async clearStatistics(): Promise<void> {
    try {
      await enqueue(this.backend.statistics, () => this.backend.statistics.clear(), 'clear');
    } catch (error) {
      if (error instanceof StatisticsStorageError) throw error;
      throw new StatisticsStorageError('Cannot clear statistics', error);
    }
  }

  /** Never return a partial backup if either read failed. */
  async exportData(): Promise<{ preferences: UserPreferences; statistics: TimerStatistic[] }> {
    const [preferences, statistics] = await Promise.all([
      this.loadPreferences(),
      this.loadStatistics(),
    ]);

    return {
      preferences,
      statistics,
    };
  }

  /** Validate the whole backup first. Newer settings in another tab supersede only the preferences. */
  async importData(input: unknown): Promise<void> {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new StatisticsStorageError('Expected a backup object');
    const data: Record<string, unknown> = { ...input };
    const records = data.statistics === undefined ? [] : data.statistics;
    if (!Array.isArray(records)) throw new StatisticsStorageError('Invalid statistics list');
    const validated = records.map(decodeStatistic);
    const days = new Set<string>();
    for (const { date } of validated) {
      if (days.has(date)) throw new StatisticsStorageError(`Duplicate statistics date: ${date}`);
      days.add(date);
    }
    const preferences =
      data.preferences === undefined ? undefined : parseImportedPreferences(data.preferences);
    if (!validated.length) {
      if (preferences) await this.savePreferences(preferences);
      return;
    }
    // Observe before waiting for the queue and the cross-tab statistics lock.
    const watch = preferences && this.backend.watchPreferences?.();
    try {
      await enqueue(
        this.backend.statistics,
        async (context) => {
          if (preferences && !watch?.changed(context?.mixedTransitions)) {
            const transition = await this.writePreferences(preferences, 'mixed');
            if (transition) context?.recordMixedPreference(transition);
          }
          await this.commitRecords(validated);
        },
        preferences ? { preferences: this.backend.preferenceQueue } : 'statistics'
      );
    } finally {
      watch?.stop();
    }
  }

  /** Local legacy keys can still exist in a desktop webview. */
  async getStorageSize(): Promise<{ tauriSize?: number; localStorageSize: number }> {
    let localStorageSize = 0;
    const keys = Object.keys(localStorage);

    for (const key of keys) {
      if (key.startsWith('tempus_ring_')) {
        const value = localStorage.getItem(key);
        if (value) {
          localStorageSize += new Blob([value]).size;
        }
      }
    }

    if (!this.backend.nativeSize) return { localStorageSize };
    try {
      return { tauriSize: await this.backend.nativeSize(), localStorageSize };
    } catch (error) {
      throw new StatisticsStorageError('Cannot measure native storage', error);
    }
  }
}
