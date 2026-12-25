import { createWebDriver } from '../src/services/web-timer';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { TimerService } from '../src/services/timer-service';
import { TimerPhase } from '../src/types';

describe('timer snapshots and completions', () => {
  let timer: TimerService;
  beforeEach(() => {
    vi.useFakeTimers();
    timer = new TimerService(createWebDriver);
  });
  afterEach(() => {
    timer.destroy();
    vi.useRealTimers();
  });

  it('replays the default work period synchronously', () => {
    const seen = vi.fn();
    timer.subscribe(seen);
    expect(seen).toHaveBeenCalledExactlyOnceWith({
      phase: 'work',
      status: 'waiting',
      duration: 1500,
      remainingTime: 1500,
      progress: 0,
      cycle: { target: 4, completed: 0 },
      totalCompleted: 0,
    });
    expect(timer.getConfig()).toEqual({
      workDuration: 1500,
      shortBreakDuration: 300,
      longBreakDuration: 900,
      sessionsUntilLongBreak: 4,
      autoStartBreaks: false,
      autoStartPomodoros: false,
    });
  });

  it('merges defaults and protects the saved configuration', async () => {
    const custom = new TimerService(createWebDriver, { workDuration: 2000 });
    expect(custom.getState().duration).toBe(2000);
    expect(custom.getConfig().shortBreakDuration).toBe(300);
    custom.getConfig().workDuration = 5;
    expect(custom.getConfig().workDuration).toBe(2000);
    custom.destroy();
    await timer.updateConfig({ sessionsUntilLongBreak: 6 });
    expect(timer.getState().cycle.target).toBe(6);
    await timer.updateConfig({ workDuration: 0, shortBreakDuration: -1 });
    expect(timer.getConfig()).toMatchObject({ workDuration: 1500, shortBreakDuration: 300 });
  });

  it('pauses and resumes at the same fractional second without extra ticks', async () => {
    const seen = vi.fn();
    const unsubscribe = timer.subscribe(seen);
    await timer.pause();
    expect(seen).toHaveBeenCalledTimes(1);
    await timer.start();
    await timer.start();
    vi.advanceTimersByTime(1500);
    expect(timer.getState().remainingTime).toBe(1499);
    expect(timer.getState().progress).toBeCloseTo(1 / 1500, 6);
    await timer.pause();
    await timer.pause();
    vi.advanceTimersByTime(5000);
    expect(seen).toHaveBeenCalledTimes(4);
    expect(timer.getState().status).toBe('paused');
    await timer.start();
    vi.advanceTimersByTime(500);
    expect(timer.getState().remainingTime).toBe(1498);
    unsubscribe();
    seen.mockClear();
    await timer.reset();
    expect(seen).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves four manual rounds and publishes the next phase before completion', async () => {
    await timer.updateConfig({ workDuration: 1, shortBreakDuration: 1, longBreakDuration: 2 });
    const ids = new Set<number>();
    const observed: string[] = [];
    timer.onComplete((event) => {
      ids.add(event.id);
      observed.push(timer.getState().phase);
    });
    const remaining: number[] = [];
    timer.subscribe((s) => remaining.push(s.remainingTime));
    for (let round = 1; round <= 4; round++) {
      await timer.start();
      expect(timer.getState()).toMatchObject({ phase: 'work', status: 'running' });
      vi.advanceTimersByTime(1000);
      await timer.updateConfig(timer.getConfig());
      const phase = round === 4 ? TimerPhase.LONG_BREAK : TimerPhase.SHORT_BREAK;
      expect(timer.getState()).toMatchObject({
        phase,
        status: 'waiting',
        cycle: { completed: round },
        totalCompleted: round,
      });
      await timer.start();
      expect(timer.getState()).toMatchObject({ phase, status: 'running' });
      vi.advanceTimersByTime(round === 4 ? 2000 : 1000);
    }
    expect(observed).toEqual([
      'short_break',
      'work',
      'short_break',
      'work',
      'short_break',
      'work',
      'long_break',
      'work',
    ]);
    expect(ids.size).toBe(8);
    expect(remaining).not.toContain(0);
    expect(timer.getState().cycle.completed).toBe(0);
  });

  it('reports the completed phase exactly once even when the next one starts immediately', async () => {
    const completed = vi.fn();
    const off = timer.onComplete(completed);
    await timer.updateConfig({ workDuration: 1, autoStartBreaks: true });
    await timer.start();
    await timer.reset();
    expect(completed).not.toHaveBeenCalled();
    await timer.start();
    vi.advanceTimersByTime(1000);
    expect(completed).toHaveBeenCalledExactlyOnceWith({
      phase: 'work',
      duration: 1,
      id: 2,
      totalCompleted: 1,
    });
    expect(timer.getState()).toMatchObject({
      phase: 'short_break',
      status: 'running',
      remainingTime: 300,
    });
    off();
    vi.advanceTimersByTime(300000);
    expect(completed).toHaveBeenCalledOnce();
  });

  it('stops the clock and disposes both subscriptions', async () => {
    const listener = vi.fn();
    timer.onComplete(listener);
    timer.subscribe(listener);
    await timer.start();
    timer.destroy();
    listener.mockClear();
    vi.advanceTimersByTime(1500000);
    expect(listener).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
