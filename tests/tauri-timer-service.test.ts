import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TauriTimerService } from '../src/services/tauri-timer-service';
import { TimerController } from '../src/services/timer-service';
import { TimerPhase, type TimerUpdate } from '../src/types';

type Update = TimerUpdate & { revision: number };
const invoke = vi.hoisted(() => vi.fn());
const unlisten = vi.hoisted(() => vi.fn());
let receive: (event: { payload: Update }) => void;
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (_name, handler) => {
    receive = handler;
    return unlisten;
  }),
}));

const work: Update = {
  revision: 1,
  control: { periodId: 1, controlVersion: 0 },
  outcome: 'unchanged',
  snapshot: {
    phase: TimerPhase.WORK,
    status: 'waiting',
    duration: 10,
    remainingTime: 10,
    progress: 0,
    cycle: { target: 4, completed: 0 },
    totalCompleted: 0,
  },
};
const rest: Update = {
  revision: 3,
  control: { periodId: 2, controlVersion: 2 },
  outcome: 'unchanged',
  snapshot: {
    ...work.snapshot,
    phase: TimerPhase.SHORT_BREAK,
    duration: 5,
    remainingTime: 5,
    cycle: { target: 4, completed: 1 },
    totalCompleted: 1,
  },
  completion: { id: 1, phase: TimerPhase.WORK, duration: 10, totalCompleted: 1 },
};

describe('Tauri clock delivery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockResolvedValueOnce(work);
  });
  it('keeps the latest tray state when command replies or notifications arrive late', async () => {
    const paint = vi.fn(),
      completed = vi.fn();
    const timer = new TauriTimerService(paint, completed);
    await timer.init();
    const running: Update = {
      revision: 4,
      control: { periodId: 2, controlVersion: 3 },
      outcome: 'applied',
      snapshot: { ...rest.snapshot, status: 'running' },
    };
    receive({ payload: running });
    invoke.mockResolvedValueOnce({ ...work, revision: 2 });
    await timer.execute('start', work.control);
    expect(invoke).toHaveBeenLastCalledWith('control_timer', {
      intent: 'start',
      target: work.control,
    });
    receive({ payload: rest });
    invoke.mockResolvedValueOnce(rest);
    await timer.refresh();
    expect(invoke).toHaveBeenLastCalledWith('get_timer_state', {});
    receive({ payload: rest });
    expect(paint).toHaveBeenCalledTimes(2);
    expect(paint).toHaveBeenLastCalledWith(running.snapshot, running.control);
    expect(completed).toHaveBeenCalledExactlyOnceWith(rest.completion);
    timer.destroy();
    receive({ payload: { ...rest, revision: 5 } });
    expect(paint).toHaveBeenCalledTimes(2);
    expect(unlisten).toHaveBeenCalledOnce();
  });
  it('reconciles a stale reply once even when the same completion is broadcast', async () => {
    const paint = vi.fn(),
      completed = vi.fn();
    const timer = new TauriTimerService(paint, completed);
    await timer.init();
    const reply = { ...rest, outcome: 'stale' as const };
    const target = { periodId: 1, controlVersion: 1 };
    invoke.mockResolvedValueOnce(reply);
    expect(await timer.execute('reset', target)).toBe('stale');
    expect(invoke).toHaveBeenLastCalledWith('control_timer', { intent: 'reset', target });
    receive({ payload: reply });
    expect(paint).toHaveBeenCalledTimes(2);
    expect(completed).toHaveBeenCalledExactlyOnceWith(rest.completion);
    timer.destroy();
  });
  it('paints the authoritative new period before notifying completion', async () => {
    const paint = vi.fn(),
      completed = vi.fn();
    const timer = new TauriTimerService(paint, completed);
    await timer.init();
    receive({ payload: rest });
    expect(paint).toHaveBeenLastCalledWith(rest.snapshot, rest.control);
    expect(paint.mock.invocationCallOrder[1]).toBeLessThan(completed.mock.invocationCallOrder[0]);
    timer.destroy();
  });
});

it('exposes only native controls without a configuration mirror or a second IPC write', () => {
  vi.clearAllMocks();
  const timer = new TimerController((publish) => new TauriTimerService(publish));
  expect(timer).not.toHaveProperty('updateConfig');
  expect(timer).not.toHaveProperty('getConfig');
  expect(timer).not.toHaveProperty('onComplete');
  expect(invoke).not.toHaveBeenCalled();
  timer.destroy();
});
