import { createWebDriver } from '../src/services/web-timer';
import { it, expect, vi } from 'vitest';
import { TimerService } from '../src/services/timer-service';
import scenarios from './timer-deadlines.json';

import { TimerClock } from '../src/services/timer-clock';
import type {
  TimerConfig,
  TimerIntent,
  TimerOutcome,
  TimerSnapshot,
} from '../src/types/timer-types';

it('settles once before rejecting a late reset from the display', async () => {
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const timer = new TimerService(createWebDriver, { workDuration: 4 });
  const seen = vi.fn();
  const completed = vi.fn();
  timer.subscribe(seen);
  timer.onComplete(completed);
  try {
    await timer.start();
    seen.mockClear();
    now = 4000;
    expect(await timer.reset()).toBe('stale');
    await timer.refresh();
    expect(seen).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ phase: 'short_break', status: 'waiting', totalCompleted: 1 })
    );
    expect(completed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ phase: 'work', id: 1 })
    );
    expect(seen.mock.invocationCallOrder[0]).toBeLessThan(completed.mock.invocationCallOrder[0]!);
  } finally {
    timer.destroy();
    clock.mockRestore();
  }
});

interface Step {
  ms?: number;
  action: string;
  target?: number[];
  patch?: Partial<TimerConfig>;
  expect?: Partial<TimerSnapshot>;
  control?: number[];
  error?: boolean;
  outcome?: TimerOutcome;
  finished?: string;
}

for (const scenario of scenarios) {
  it('clock: ' + scenario.name, () => {
    let now = 0;
    let config = {
      workDuration: 4,
      shortBreakDuration: 2,
      longBreakDuration: 8,
      sessionsUntilLongBreak: 2,
      autoStartBreaks: false,
      autoStartPomodoros: false,
    };
    const clock = new TimerClock(config);
    let control = clock.process({ intent: 'read' }, now).update.control;
    for (const step of scenario.steps as Step[]) {
      now += step.ms ?? 0;
      const target = step.target
        ? { periodId: step.target[0]!, controlVersion: step.target[1]! }
        : control;
      const candidate = { ...config, ...step.patch };
      const { update, error } = clock.process(
        step.action === 'configure'
          ? { intent: 'configure', config: candidate }
          : step.action === 'read'
            ? { intent: 'read' }
            : { intent: step.action as TimerIntent, target },
        now
      );
      expect(Boolean(error)).toBe(step.error ?? false);
      if (!error && step.patch) config = candidate;
      expect(update.outcome).toBe(
        step.outcome ?? (step.action === 'read' || step.error ? 'unchanged' : 'applied')
      );
      expect(update.completion?.phase).toBe(step.finished);
      if (step.finished) expect(update.completion?.id).toBe(control.periodId);
      control = update.control;
      if (step.control) expect([control.periodId, control.controlVersion]).toEqual(step.control);
      if (step.expect) expect(update.snapshot).toMatchObject(step.expect);
    }
  });
}
