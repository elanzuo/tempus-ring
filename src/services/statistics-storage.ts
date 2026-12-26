import { invoke } from '@tauri-apps/api/core';
import type {
  StatisticsBackend,
  StatisticsSession,
  TimerStatistic,
} from '../types/statistics-types';
import { TimerPhase } from '../types/timer-types';
import { elapsedWholeSeconds } from './statistics-time';

const PREFIX = 'tempus_ring_stat_';
const PHASES = Object.values(TimerPhase);

export class StatisticsStorageError extends Error {
  override name = 'StatisticsStorageError';
  constructor(
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
  }
}

function fields(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new StatisticsStorageError('Expected a statistics record');
  return { ...input };
}

function field(raw: Record<string, unknown>, web: string, native: string) {
  if (web in raw && native in raw)
    throw new StatisticsStorageError(`Duplicate statistics field: ${web}`);
  return web in raw ? raw[web] : raw[native];
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw new StatisticsStorageError('Invalid statistics count or duration');
  return value;
}

function validDay(day: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}

function statisticDay(key: string) {
  if (!key.startsWith(PREFIX)) return;
  const date = key.slice(PREFIX.length);
  return validDay(date) ? date : undefined;
}

function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    validDay(value.slice(0, 10)) &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(
      value
    )
  );
}

function session(input: unknown): StatisticsSession {
  const raw = fields(input);
  const startTime = field(raw, 'startTime', 'start_time');
  const endTime = field(raw, 'endTime', 'end_time');
  const phase = field(raw, 'type', 'session_type');
  const type = PHASES.find((item) => item === phase);
  const { completed } = raw;
  if (
    !timestamp(startTime) ||
    !timestamp(endTime) ||
    type === undefined ||
    typeof completed !== 'boolean'
  )
    throw new StatisticsStorageError('Invalid statistics session');
  const entry = { startTime, endTime, type, completed };
  const seconds = elapsedWholeSeconds(entry);
  if (!Number.isFinite(seconds)) throw new StatisticsStorageError('Invalid statistics session');
  if (seconds < 0) throw new StatisticsStorageError('Session ends before it starts');
  return entry;
}

/** Native files keep snake_case. Browser records and application callers use camelCase. */
export function decodeStatistic(input: unknown): TimerStatistic {
  const raw = fields(input);
  const { id, date, sessions } = raw;
  if (
    typeof id !== 'string' ||
    typeof date !== 'string' ||
    !validDay(date) ||
    !Array.isArray(sessions)
  )
    throw new StatisticsStorageError('Invalid statistics record or calendar date');
  return {
    id,
    date,
    completedPomodoros: integer(field(raw, 'completedPomodoros', 'completed_pomodoros')),
    totalWorkTime: integer(field(raw, 'totalWorkTime', 'total_work_time')),
    totalBreakTime: integer(field(raw, 'totalBreakTime', 'total_break_time')),
    sessions: sessions.map(session),
  };
}

/** Check for pending deletions without parsing damaged records or counting unrelated keys. */
export function hasWebStatistics(): boolean {
  return Object.keys(localStorage).some((key) => statisticDay(key) !== undefined);
}

export const webStatistics: StatisticsBackend = {
  coordination: 'web',
  async commit(records) {
    for (const value of records) {
      try {
        localStorage.setItem(PREFIX + value.date, JSON.stringify(value));
      } catch (error) {
        throw new StatisticsStorageError(`Cannot save statistics for ${value.date}`, error);
      }
    }
  },
  async read(fromDate, toDate) {
    const result: TimerStatistic[] = [];
    for (const key of Object.keys(localStorage)) {
      const date = statisticDay(key);
      if (!date) continue;
      if ((fromDate && date < fromDate) || (toDate && date > toDate)) continue;
      try {
        const item = decodeStatistic(JSON.parse(localStorage.getItem(key) ?? 'null'));
        if (item.date !== date) throw new StatisticsStorageError('Date does not match key');
        result.push(item);
      } catch (error) {
        throw new StatisticsStorageError(`Cannot read statistics for ${date}`, error);
      }
    }
    return result.sort((a, b) => a.date.localeCompare(b.date));
  },
  async clear() {
    for (const key of Object.keys(localStorage)) {
      if (statisticDay(key)) localStorage.removeItem(key);
    }
  },
};

export const desktopStatistics: StatisticsBackend = {
  coordination: 'desktop',
  commit: (records, expected) =>
    invoke('commit_statistics', { records, expected: expected ?? null }),
  async read(fromDate, toDate) {
    const rows = await invoke<unknown>('load_statistics', { fromDate, toDate });
    if (!Array.isArray(rows))
      throw new StatisticsStorageError('Invalid native statistics response');
    return rows.map(decodeStatistic);
  },
  clear: () => invoke('clear_statistics'),
};
