import { createWebDriver } from '../src/services/web-timer';
import { describe, expect, it, vi } from 'vitest';
import { TimerService } from '../src/services/timer-service';
import scenarios from './timer-scenarios.json';

describe('shared timer contract', () => {
  for (const scenario of scenarios) {
    it(scenario.name, async () => {
      vi.useFakeTimers();
      const timer = new TimerService(createWebDriver, {
        workDuration: 4,
        shortBreakDuration: 2,
        longBreakDuration: 8,
        sessionsUntilLongBreak: 2,
      });
      const completed = vi.fn();
      timer.onComplete(completed);
      const seen = vi.fn();
      timer.subscribe(seen);
      try {
        for (const { action, expected, finished } of scenario.steps) {
          completed.mockClear();
          if (typeof action === 'number') vi.advanceTimersByTime(action * 1000);
          else if (typeof action === 'object') await timer.updateConfig(action);
          else if (action === 'start') await timer.start();
          else if (action === 'pause') await timer.pause();
          else if (action === 'reset') await timer.reset();
          else throw new Error('Unknown step');
          expect(timer.getState()).toEqual(expected);
          expect(seen).toHaveBeenLastCalledWith(expected);
          expect(completed.mock.calls.map(([event]) => event.phase)).toEqual(
            finished ? [finished] : []
          );
        }
      } finally {
        timer.destroy();
        vi.useRealTimers();
      }
    });
  }
});
