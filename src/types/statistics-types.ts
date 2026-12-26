import type { TimerPhase } from './timer-types';

export interface StatisticsSession {
  startTime: string;
  endTime: string;
  type: TimerPhase;
  completed: boolean;
}

export interface ExportedStatisticsSession extends StatisticsSession {
  id: string;
  date: string;
  duration: number;
}

export interface TimerStatistic {
  id: string;
  date: string;
  completedPomodoros: number;
  totalWorkTime: number;
  totalBreakTime: number;
  sessions: StatisticsSession[];
}

export interface StatisticsBackend {
  /** Wrappers must share the same local queue and cross-tab synchronization policy. */
  readonly coordination: 'web' | 'desktop';
  /** Native commands can mutate the same files independently of the frontend queue. */
  commit(records: TimerStatistic[], expected?: TimerStatistic[]): Promise<void>;
  read(fromDate?: string, toDate?: string): Promise<TimerStatistic[]>;
  clear(): Promise<void>;
}

export interface DailyStatistics {
  date: string;
  completedPomodoros: number;
  totalWorkTime: number;
  totalBreakTime: number;
  totalSessions: number;
  efficiency: number;
}

export interface WeeklyStatistics {
  weekStart: string;
  weekEnd: string;
  totalPomodoros: number;
  totalWorkTime: number;
  totalBreakTime: number;
  averagePomodorosPerDay: number;
  dailyBreakdown: DailyStatistics[];
}

export interface MonthlyStatistics {
  month: string;
  year: number;
  totalPomodoros: number;
  totalWorkTime: number;
  totalBreakTime: number;
  completionRate: number;
  productiveHours: number;
  weeklyBreakdown: WeeklyStatistics[];
}

export interface StatisticsExport {
  exportDate: string;
  dateRange: {
    from: string;
    to: string;
  };
  summary: {
    totalPomodoros: number;
    totalWorkTime: number;
    totalBreakTime: number;
    totalSessions: number;
  };
  dailyStats: DailyStatistics[];
  completedSessions: ExportedStatisticsSession[];
}
