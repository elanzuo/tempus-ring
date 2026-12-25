import type { TimerStatistic } from '../src/types/statistics-types';
import { StatisticsService } from '../src/services/statistics-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TimerPhase } from '../src/types/timer-types';

// Create mock storage service instance
const mockStorageService = {
  saveStatistic: vi.fn(),
  async updateStatistic(
    day: string,
    change: (previous: TimerStatistic | undefined) => TimerStatistic
  ) {
    const [previous] = await this.loadStatistics(day, day);
    await this.saveStatistic(change(previous));
  },
  loadStatistics: vi.fn(),
  clearStatistics: vi.fn(),
};

describe('StatisticsService', () => {
  let statisticsService: StatisticsService;

  beforeEach(() => {
    vi.clearAllMocks();
    statisticsService = StatisticsService.getInstance({ ...mockStorageService });
  });

  describe('Storage ownership', () => {
    it('shares sessions only for the same store', () => {
      const instance1 = StatisticsService.getInstance(mockStorageService);
      const instance2 = StatisticsService.getInstance(mockStorageService);
      expect(instance1).toBe(instance2);
      expect(instance1).not.toBe(statisticsService);
    });
  });

  describe('Session Tracking', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('attributes a session to its start date across midnight', async () => {
      vi.setSystemTime(new Date('2025-01-15T23:59:00Z'));
      mockStorageService.loadStatistics.mockResolvedValue([]);
      statisticsService.startSession(TimerPhase.WORK);
      vi.advanceTimersByTime(120000);
      await statisticsService.completeSession(TimerPhase.WORK);
      expect(mockStorageService.saveStatistic).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2025-01-15', totalWorkTime: 120 })
      );
    });

    it('should complete a work session successfully', async () => {
      const startTime = new Date('2025-01-15T10:00:00Z');
      const endTime = new Date('2025-01-15T10:25:00Z'); // 25 minutes later
      
      vi.setSystemTime(startTime);
      statisticsService.startSession(TimerPhase.WORK);
      
      vi.setSystemTime(endTime);
      
      // Mock existing statistic
      const existingStatistic: TimerStatistic = {
        id: 'stat-2025-01-15',
        date: '2025-01-15',
        completedPomodoros: 0,
        totalWorkTime: 0,
        totalBreakTime: 0,
        sessions: [],
      };
      
      mockStorageService.loadStatistics.mockResolvedValue([existingStatistic]);
      
      await statisticsService.completeSession(TimerPhase.WORK, true);
      
      expect(mockStorageService.saveStatistic).toHaveBeenCalledWith({
        id: 'stat-2025-01-15',
        date: '2025-01-15',
        completedPomodoros: 1,
        totalWorkTime: 1500, // 25 minutes in seconds
        totalBreakTime: 0,
        sessions: [
          {
            startTime: startTime.toISOString(),
            endTime: endTime.toISOString(),
            type: TimerPhase.WORK,
            completed: true,
          },
        ],
      });
    });

    it('should complete a break session successfully', async () => {
      const startTime = new Date('2025-01-15T10:30:00Z');
      const endTime = new Date('2025-01-15T10:35:00Z'); // 5 minutes later
      
      vi.setSystemTime(startTime);
      statisticsService.startSession(TimerPhase.SHORT_BREAK);
      
      vi.setSystemTime(endTime);
      
      const existingStatistic: TimerStatistic = {
        id: 'stat-2025-01-15',
        date: '2025-01-15',
        completedPomodoros: 1,
        totalWorkTime: 1500,
        totalBreakTime: 0,
        sessions: [],
      };
      
      mockStorageService.loadStatistics.mockResolvedValue([existingStatistic]);
      
      await statisticsService.completeSession(TimerPhase.SHORT_BREAK, true);
      
      expect(mockStorageService.saveStatistic).toHaveBeenCalledWith({
        id: 'stat-2025-01-15',
        date: '2025-01-15',
        completedPomodoros: 1,
        totalWorkTime: 1500,
        totalBreakTime: 300, // 5 minutes in seconds
        sessions: [
          {
            startTime: startTime.toISOString(),
            endTime: endTime.toISOString(),
            type: TimerPhase.SHORT_BREAK,
            completed: true,
          },
        ],
      });
    });

    it('should handle incomplete sessions', async () => {
      const startTime = new Date('2025-01-15T10:00:00Z');
      const endTime = new Date('2025-01-15T10:10:00Z'); // Interrupted after 10 minutes
      
      vi.setSystemTime(startTime);
      statisticsService.startSession(TimerPhase.WORK);
      
      vi.setSystemTime(endTime);
      
      const existingStatistic: TimerStatistic = {
        id: 'stat-2025-01-15',
        date: '2025-01-15',
        completedPomodoros: 0,
        totalWorkTime: 0,
        totalBreakTime: 0,
        sessions: [],
      };
      
      mockStorageService.loadStatistics.mockResolvedValue([existingStatistic]);
      
      await statisticsService.completeSession(TimerPhase.WORK, false);
      
      const savedStatistic = mockStorageService.saveStatistic.mock.calls[0][0];
      expect(savedStatistic.completedPomodoros).toBe(0); // Not incremented for incomplete session
      expect(savedStatistic.totalWorkTime).toBe(0); // No time added for incomplete session
      expect(savedStatistic.sessions[0].completed).toBe(false);
    });

    it('should warn when completing session without starting', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      
      await statisticsService.completeSession(TimerPhase.WORK, true);
      
      expect(consoleSpy).toHaveBeenCalledWith('No active session to complete');
      expect(mockStorageService.saveStatistic).not.toHaveBeenCalled();
      
      consoleSpy.mockRestore();
    });
  });

  describe('Daily Statistics', () => {
    it('should return null for non-existent date', async () => {
      mockStorageService.loadStatistics.mockResolvedValue([]);
      
      const result = await statisticsService.getDailyStatistics('2025-01-15');
      
      expect(result).toBeNull();
      expect(mockStorageService.loadStatistics).toHaveBeenCalledWith('2025-01-15', '2025-01-15');
    });

    it('should return daily statistics with efficiency calculation', async () => {
      const mockStatistic: TimerStatistic = {
        id: 'stat-2025-01-15',
        date: '2025-01-15',
        completedPomodoros: 3,
        totalWorkTime: 4500, // 75 minutes
        totalBreakTime: 900, // 15 minutes
        sessions: [
          {
            startTime: '2025-01-15T10:00:00Z',
            endTime: '2025-01-15T10:25:00Z',
            type: TimerPhase.WORK,
            completed: true,
          },
          {
            startTime: '2025-01-15T10:30:00Z',
            endTime: '2025-01-15T10:35:00Z',
            type: TimerPhase.SHORT_BREAK,
            completed: true,
          },
          {
            startTime: '2025-01-15T11:00:00Z',
            endTime: '2025-01-15T11:15:00Z',
            type: TimerPhase.WORK,
            completed: false,
          },
        ],
      };
      
      mockStorageService.loadStatistics.mockResolvedValue([mockStatistic]);
      
      const result = await statisticsService.getDailyStatistics('2025-01-15');
      
      expect(result).toEqual({
        date: '2025-01-15',
        completedPomodoros: 3,
        totalWorkTime: 4500,
        totalBreakTime: 900,
        totalSessions: 3,
        efficiency: 66.66666666666666, // 2 completed out of 3 sessions
      });
    });
  });

  describe('Weekly Statistics', () => {
    it('should calculate weekly statistics correctly', async () => {
      const weekStart = new Date('2025-01-13'); // Monday
      
      // Mock statistics for the week
      const mockStatistics: TimerStatistic[] = [
        {
          id: 'stat-2025-01-13',
          date: '2025-01-13',
          completedPomodoros: 4,
          totalWorkTime: 6000,
          totalBreakTime: 900,
          sessions: [
            { startTime: '2025-01-13T10:00:00Z', endTime: '2025-01-13T10:25:00Z', type: TimerPhase.WORK, completed: true },
            { startTime: '2025-01-13T10:30:00Z', endTime: '2025-01-13T10:35:00Z', type: TimerPhase.SHORT_BREAK, completed: true },
          ],
        },
        {
          id: 'stat-2025-01-14',
          date: '2025-01-14',
          completedPomodoros: 2,
          totalWorkTime: 3000,
          totalBreakTime: 600,
          sessions: [
            { startTime: '2025-01-14T14:00:00Z', endTime: '2025-01-14T14:25:00Z', type: TimerPhase.WORK, completed: true },
          ],
        },
      ];
      
      mockStorageService.loadStatistics.mockResolvedValue(mockStatistics);
      
      const result = await statisticsService.getWeeklyStatistics(weekStart);
      
      expect(result.weekStart).toBe('2025-01-13');
      expect(result.weekEnd).toBe('2025-01-19');
      expect(result.totalPomodoros).toBe(6);
      expect(result.totalWorkTime).toBe(9000);
      expect(result.totalBreakTime).toBe(1500);
      expect(result.averagePomodorosPerDay).toBe(6 / 7);
      expect(result.dailyBreakdown).toHaveLength(7);
    });
  });

  describe('Monthly Statistics', () => {
    it('should calculate monthly statistics correctly', async () => {
      const mockStatistics: TimerStatistic[] = [
        {
          id: 'stat-2025-01-01',
          date: '2025-01-01',
          completedPomodoros: 5,
          totalWorkTime: 7500,
          totalBreakTime: 1200,
          sessions: [
            { startTime: '2025-01-01T10:00:00Z', endTime: '2025-01-01T10:25:00Z', type: TimerPhase.WORK, completed: true },
            { startTime: '2025-01-01T11:00:00Z', endTime: '2025-01-01T11:15:00Z', type: TimerPhase.WORK, completed: false },
          ],
        },
      ];
      
      mockStorageService.loadStatistics.mockResolvedValue(mockStatistics);
      
      const result = await statisticsService.getMonthlyStatistics(2025, 1);
      
      expect(result.month).toBe('January');
      expect(result.year).toBe(2025);
      expect(result.totalPomodoros).toBe(5);
      expect(result.totalWorkTime).toBe(7500);
      expect(result.totalBreakTime).toBe(1200);
      expect(result.completionRate).toBe(50); // 1 completed out of 2 sessions
      expect(result.productiveHours).toBe(2.08); // 7500 seconds / 3600
    });
  });

  describe('Statistics Export', () => {
    it('should export statistics with correct format', async () => {
      const mockStatistics: TimerStatistic[] = [
        {
          id: 'stat-2025-01-15',
          date: '2025-01-15',
          completedPomodoros: 2,
          totalWorkTime: 3000,
          totalBreakTime: 600,
          sessions: [
            {
              startTime: '2025-01-15T10:00:00Z',
              endTime: '2025-01-15T10:25:00Z',
              type: TimerPhase.WORK,
              completed: true,
            },
            {
              startTime: '2025-01-15T10:30:00Z',
              endTime: '2025-01-15T10:35:00Z',
              type: TimerPhase.SHORT_BREAK,
              completed: true,
            },
          ],
        },
      ];
      
      mockStorageService.loadStatistics.mockResolvedValue(mockStatistics);
      
      const exportDate = new Date('2025-01-16T12:00:00Z');
      vi.setSystemTime(exportDate);
      
      const result = await statisticsService.exportStatistics('2025-01-15', '2025-01-15');
      
      expect(mockStorageService.loadStatistics).toHaveBeenCalledTimes(1);
      expect(result.exportDate).toBe(exportDate.toISOString());
      expect(result.dateRange).toEqual({
        from: '2025-01-15',
        to: '2025-01-15',
      });
      expect(result.summary.totalPomodoros).toBe(2);
      expect(result.summary.totalWorkTime).toBe(3000);
      expect(result.summary.totalBreakTime).toBe(600);
      expect(result.summary.totalSessions).toBe(2);
      expect(result.completedSessions).toHaveLength(2);
    });
  });

  describe('Total Statistics', () => {
    it('should calculate total statistics across all data', async () => {
      const mockStatistics: TimerStatistic[] = [
        {
          id: 'stat-2025-01-13',
          date: '2025-01-13',
          completedPomodoros: 4,
          totalWorkTime: 6000,
          totalBreakTime: 900,
          sessions: [],
        },
        {
          id: 'stat-2025-01-14',
          date: '2025-01-14',
          completedPomodoros: 3,
          totalWorkTime: 4500,
          totalBreakTime: 600,
          sessions: [],
        },
      ];
      
      mockStorageService.loadStatistics.mockResolvedValue(mockStatistics);
      
      const result = await statisticsService.getTotalStatistics();
      
      expect(result.totalPomodoros).toBe(7);
      expect(result.totalWorkTime).toBe(10500);
      expect(result.totalBreakTime).toBe(1500);
      expect(result.totalDays).toBe(2);
      expect(result.averagePomodorosPerDay).toBe(3.5);
    });

    it('should handle empty statistics gracefully', async () => {
      mockStorageService.loadStatistics.mockResolvedValue([]);
      
      const result = await statisticsService.getTotalStatistics();
      
      expect(result.totalPomodoros).toBe(0);
      expect(result.totalWorkTime).toBe(0);
      expect(result.totalBreakTime).toBe(0);
      expect(result.totalDays).toBe(0);
      expect(result.averagePomodorosPerDay).toBe(0);
    });
  });

  describe('Clear Statistics', () => {
    it('should clear all statistics', async () => {
      await statisticsService.clearAllStatistics();
      
      expect(mockStorageService.clearStatistics).toHaveBeenCalled();
    });
  });

  describe('UTC calendar boundaries', () => {
    it('formats an entire week across the year boundary', async () => {
      mockStorageService.loadStatistics.mockResolvedValue([]);
      const result = await statisticsService.getWeeklyStatistics(new Date('2024-12-29T23:59:00Z'));
      expect(result.weekStart).toBe('2024-12-29');
      expect(result.weekEnd).toBe('2025-01-04');
    });

    it('starts the month breakdown on Sunday', async () => {
      mockStorageService.loadStatistics.mockResolvedValue([]);
      const january = await statisticsService.getMonthlyStatistics(2025, 1);
      expect(january.weeklyBreakdown[0]?.weekStart).toBe('2024-12-29');
      expect(mockStorageService.loadStatistics).toHaveBeenCalledTimes(1);
    });

    it('includes the week shared by January and February in both months', async () => {
      mockStorageService.loadStatistics.mockResolvedValue([]);
      const january = await statisticsService.getMonthlyStatistics(2025, 1);
      const february = await statisticsService.getMonthlyStatistics(2025, 2);
      expect(january.weeklyBreakdown.at(-1)?.weekStart).toBe('2025-01-26');
      expect(february.weeklyBreakdown[0]?.weekStart).toBe('2025-01-26');
    });
  });

  describe('Error Handling', () => {
    it('rejects an invalid week before querying storage', async () => {
      await expect(statisticsService.getWeeklyStatistics(new Date(NaN))).rejects.toThrow('Invalid date format');
      expect(mockStorageService.loadStatistics).not.toHaveBeenCalled();
    });

    it('should handle storage service errors gracefully', async () => {
      mockStorageService.loadStatistics.mockRejectedValue(new Error('Storage error'));
      
      // Should not throw, but let the error propagate to the caller
      await expect(statisticsService.getDailyStatistics('2025-01-15')).rejects.toThrow('Storage error');
    });
  });
});