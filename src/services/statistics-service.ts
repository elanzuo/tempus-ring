import type {
  DailyStatistics,
  MonthlyStatistics,
  StatisticsExport,
  StatisticsSession,
  TimerStatistic,
  WeeklyStatistics,
} from '../types/statistics-types';
import { TimerPhase } from '../types/timer-types';
import { elapsedWholeSeconds } from './statistics-time';
import type { StorageService } from './storage-service';

class StatisticsError extends Error {}

// Persisted day keys have always been UTC dates. Keep calendar math in the same zone.
function dateKey(date: Date): string {
  if (!Number.isFinite(date.getTime())) throw new StatisticsError('Invalid date format');
  return date.toISOString().slice(0, 10);
}

function plusDays(date: Date, days: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function daily(stat: TimerStatistic): DailyStatistics {
  const totalSessions = stat.sessions.length;
  const completed = stat.sessions.filter((session) => session.completed).length;
  return {
    date: stat.date,
    completedPomodoros: stat.completedPomodoros,
    totalWorkTime: stat.totalWorkTime,
    totalBreakTime: stat.totalBreakTime,
    totalSessions,
    efficiency: totalSessions ? (completed / totalSessions) * 100 : 0,
  };
}

function weekly(start: Date, records: TimerStatistic[]): WeeklyStatistics {
  const dailyBreakdown: DailyStatistics[] = [];
  let totalPomodoros = 0;
  let totalWorkTime = 0;
  let totalBreakTime = 0;
  for (let i = 0; i < 7; i++) {
    const date = dateKey(plusDays(start, i));
    const record = records.find((item) => item.date === date);
    const day = record
      ? daily(record)
      : {
          date,
          completedPomodoros: 0,
          totalWorkTime: 0,
          totalBreakTime: 0,
          totalSessions: 0,
          efficiency: 0,
        };
    dailyBreakdown.push(day);
    totalPomodoros += day.completedPomodoros;
    totalWorkTime += day.totalWorkTime;
    totalBreakTime += day.totalBreakTime;
  }
  return {
    weekStart: dateKey(start),
    weekEnd: dateKey(plusDays(start, 6)),
    dailyBreakdown,
    totalPomodoros,
    totalWorkTime,
    totalBreakTime,
    averagePomodorosPerDay: totalPomodoros / 7,
  };
}

type StatisticsStore = Pick<
  StorageService,
  'updateStatistic' | 'loadStatistics' | 'clearStatistics'
>;

interface ActiveSession {
  readonly start: Date;
  readonly type: TimerPhase;
  finish?: { end: Date; completed: boolean };
  saving: Promise<void> | undefined;
}

function durationSeconds(session: StatisticsSession) {
  const seconds = elapsedWholeSeconds(session);
  if (!Number.isFinite(seconds) || seconds < 0)
    throw new StatisticsError('Invalid session interval');
  return seconds;
}

export class StatisticsService {
  private static readonly instances = new WeakMap<StatisticsStore, StatisticsService>();
  private active: ActiveSession | undefined;

  private constructor(private readonly storageService: StatisticsStore) {}

  /** Statistics only require record access, independent of the preferences platform. */
  public static getInstance(storage: StatisticsStore): StatisticsService {
    const existing = StatisticsService.instances.get(storage);
    if (existing) return existing;
    const service = new StatisticsService(storage);
    StatisticsService.instances.set(storage, service);
    return service;
  }

  /** Attribute the whole session to its UTC start day. */
  startSession(type: TimerPhase): void {
    this.active = { start: new Date(), type, saving: undefined };
  }

  /** Snapshot the completion before yielding. Retries retain the original interval. */
  async completeSession(type: TimerPhase, completed = true): Promise<void> {
    const session = this.active;
    if (!session) {
      console.warn('No active session to complete');
      return;
    }
    if (session.type !== type) throw new StatisticsError('Session phase does not match');
    if (session.saving) return session.saving;

    const finish = session.finish ?? { end: new Date(), completed };
    const entry: StatisticsSession = {
      startTime: session.start.toISOString(),
      endTime: finish.end.toISOString(),
      type,
      completed: finish.completed,
    };
    const duration = durationSeconds(entry);
    session.finish = finish;
    const day = dateKey(session.start);
    session.saving = this.storageService.updateStatistic(day, (previous) =>
      this.append(previous ?? this.emptyDay(day), entry, duration)
    );
    try {
      await session.saving;
      if (this.active === session) this.active = undefined;
    } finally {
      session.saving = undefined;
    }
  }

  private append(previous: TimerStatistic, entry: StatisticsSession, duration: number) {
    const record = { ...previous, sessions: [...previous.sessions, entry] };
    if (entry.completed) {
      if (entry.type === TimerPhase.WORK) {
        record.completedPomodoros++;
        record.totalWorkTime += duration;
      } else {
        record.totalBreakTime += duration;
      }
    }
    return record;
  }

  /** An absent date is distinct from a recorded day with zero completions. */
  async getDailyStatistics(date: string): Promise<DailyStatistics | null> {
    const [record] = await this.storageService.loadStatistics(date, date);
    return record ? daily(record) : null;
  }

  /** Always return seven UTC days starting at the requested date. */
  async getWeeklyStatistics(weekStart: Date): Promise<WeeklyStatistics> {
    return weekly(
      weekStart,
      await this.storageService.loadStatistics(dateKey(weekStart), dateKey(plusDays(weekStart, 6)))
    );
  }

  /** Overlapping weeks remain complete, but only days in this month contribute to its totals. */
  async getMonthlyStatistics(year: number, month: number): Promise<MonthlyStatistics> {
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0));
    const firstWeek = plusDays(monthStart, -monthStart.getUTCDay());
    const lastDay = plusDays(monthEnd, 6 - monthEnd.getUTCDay());
    const records = await this.storageService.loadStatistics(dateKey(firstWeek), dateKey(lastDay));
    const from = dateKey(monthStart);
    const to = dateKey(monthEnd);
    const statistics = records.filter((item) => item.date >= from && item.date <= to);

    let totalPomodoros = 0;
    let totalWorkTime = 0;
    let totalBreakTime = 0;
    let totalSessions = 0;
    let completedSessions = 0;

    for (const stat of statistics) {
      totalPomodoros += stat.completedPomodoros;
      totalWorkTime += stat.totalWorkTime;
      totalBreakTime += stat.totalBreakTime;
      totalSessions += stat.sessions.length;
      completedSessions += stat.sessions.filter((s) => s.completed).length;
    }

    const completionRate = totalSessions > 0 ? (completedSessions / totalSessions) * 100 : 0;
    const productiveHours = Math.round((totalWorkTime / 3600) * 100) / 100;

    const weeklyBreakdown: WeeklyStatistics[] = [];
    for (let start = firstWeek; start <= monthEnd; start = plusDays(start, 7)) {
      weeklyBreakdown.push(weekly(start, records));
    }

    return {
      month: monthStart.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }),
      year,
      totalPomodoros,
      totalWorkTime,
      totalBreakTime,
      completionRate,
      productiveHours,
      weeklyBreakdown,
    };
  }

  /** Return recorded days only, unlike the seven-day weekly view. */
  async getStatisticsRange(fromDate: string, toDate: string): Promise<DailyStatistics[]> {
    const statistics = await this.storageService.loadStatistics(fromDate, toDate);

    return statistics.map(daily);
  }

  /** Build details and totals from one snapshot even if another record arrives mid-export. */
  async exportStatistics(fromDate: string, toDate: string): Promise<StatisticsExport> {
    const statistics = await this.storageService.loadStatistics(fromDate, toDate);
    const dailyStats = statistics.map(daily);

    let totalPomodoros = 0;
    let totalWorkTime = 0;
    let totalBreakTime = 0;
    let totalSessions = 0;
    const completedSessions: StatisticsExport['completedSessions'] = [];

    for (const stat of statistics) {
      totalPomodoros += stat.completedPomodoros;
      totalWorkTime += stat.totalWorkTime;
      totalBreakTime += stat.totalBreakTime;
      totalSessions += stat.sessions.length;

      for (const session of stat.sessions) {
        if (session.completed) {
          completedSessions.push({
            id: `${stat.date}-${session.startTime}`,
            date: stat.date,
            startTime: session.startTime,
            endTime: session.endTime,
            type: session.type,
            duration: durationSeconds(session),
            completed: session.completed,
          });
        }
      }
    }

    return {
      exportDate: new Date().toISOString(),
      dateRange: {
        from: fromDate,
        to: toDate,
      },
      summary: {
        totalPomodoros,
        totalWorkTime,
        totalBreakTime,
        totalSessions,
      },
      dailyStats,
      completedSessions,
    };
  }

  /** Average over recorded days only. */
  async getTotalStatistics(): Promise<{
    totalPomodoros: number;
    totalWorkTime: number;
    totalBreakTime: number;
    totalDays: number;
    averagePomodorosPerDay: number;
  }> {
    const allStatistics = await this.storageService.loadStatistics();

    let totalPomodoros = 0;
    let totalWorkTime = 0;
    let totalBreakTime = 0;
    const totalDays = allStatistics.length;

    for (const stat of allStatistics) {
      totalPomodoros += stat.completedPomodoros;
      totalWorkTime += stat.totalWorkTime;
      totalBreakTime += stat.totalBreakTime;
    }

    const averagePomodorosPerDay = totalDays > 0 ? totalPomodoros / totalDays : 0;

    return {
      totalPomodoros,
      totalWorkTime,
      totalBreakTime,
      totalDays,
      averagePomodorosPerDay,
    };
  }

  /** Retain preferences while removing session history. */
  async clearAllStatistics(): Promise<void> {
    await this.storageService.clearStatistics();
  }

  private emptyDay(dateKey: string): TimerStatistic {
    return {
      id: `stat-${dateKey}`,
      date: dateKey,
      completedPomodoros: 0,
      totalWorkTime: 0,
      totalBreakTime: 0,
      sessions: [],
    };
  }
}
