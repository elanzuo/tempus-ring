import {
  type TimerCompletion,
  type TimerConfig,
  type TimerControl,
  type TimerIntent,
  type TimerOutcome,
  TimerPhase,
  type TimerSnapshot,
  type TimerUpdate,
} from '../types/timer-types';
import { TIMER_FIELDS, validTimerConfig } from './timer-config';

function durationFor(phase: TimerPhase, config: TimerConfig) {
  switch (phase) {
    case TimerPhase.WORK:
      return config.workDuration;
    case TimerPhase.SHORT_BREAK:
      return config.shortBreakDuration;
    case TimerPhase.LONG_BREAK:
      return config.longBreakDuration;
  }
}

/** Use the configured first work period while the driver initializes. */
export function initialSnapshot(config: TimerConfig): TimerSnapshot {
  return {
    phase: TimerPhase.WORK,
    status: 'waiting',
    duration: config.workDuration,
    remainingTime: config.workDuration,
    progress: 0,
    cycle: { target: config.sessionsUntilLongBreak, completed: 0 },
    totalCompleted: 0,
  };
}

export type ClockAction =
  | { intent: 'read' }
  | { intent: 'configure'; config: TimerConfig }
  | { intent: TimerIntent; target: TimerControl };
export class TimerConfigError extends Error {}

/** Keep time progression and user intent in one deterministic transition. */
export class TimerClock {
  private config: TimerConfig;
  private state: TimerSnapshot;
  private deadline = 0;
  private remainingMs = 0;
  private cycleStarted = false;
  private periodId = 1;
  private controlVersion = 0;

  constructor(config: TimerConfig) {
    if (!validTimerConfig(config, 'clock'))
      throw new TimerConfigError('Invalid initial timer configuration');
    this.config = { ...config };
    this.state = initialSnapshot(config);
  }

  /** Return a copy so editing future defaults cannot mutate a running clock. */
  getConfig(): TimerConfig {
    return { ...this.config };
  }

  /** Settle elapsed time even when the input is stale or configuration fails. */
  process(action: ClockAction, now: number) {
    const before = this.state;
    const completion = this.advance(now);
    let outcome: TimerOutcome = 'unchanged';
    let error: TimerConfigError | undefined;
    if (action.intent === 'configure') {
      const c = action.config;
      if (!validTimerConfig(c, 'clock')) {
        error = new TimerConfigError('Invalid timer configuration');
      } else if (TIMER_FIELDS.some((key) => c[key] !== this.config[key])) {
        this.config = { ...c };
        if (this.state.status === 'waiting') this.prepare(this.state.phase, false);
        outcome = 'applied';
      }
    } else if (action.intent !== 'read') {
      outcome = this.execute(action.intent, action.target, now);
    }
    const control = { periodId: this.periodId, controlVersion: this.controlVersion };
    const update: TimerUpdate = { snapshot: this.state, control, outcome };
    if (completion) update.completion = completion;
    const changed = this.state !== before;
    const delay =
      this.state.status === 'running' ? Math.ceil(this.remainingMs % 1000 || 1000) : undefined;
    return { update, error, changed, delay };
  }

  private advance(now: number): TimerCompletion | undefined {
    const s = this.state;
    if (s.status !== 'running') return;
    this.remainingMs = Math.max(0, this.deadline - now);
    if (this.remainingMs === 0) return this.finish(now);
    const remainingTime = Math.ceil(this.remainingMs / 1000);
    if (s.remainingTime !== remainingTime)
      this.state = { ...s, remainingTime, progress: (s.duration - remainingTime) / s.duration };
    return;
  }

  private execute(intent: TimerIntent, target: TimerControl, now: number): TimerOutcome {
    if (target.periodId !== this.periodId || target.controlVersion !== this.controlVersion)
      return 'stale';
    const { status, phase } = this.state;
    if (
      (intent === 'start' && status === 'waiting') ||
      (intent === 'resume' && status === 'paused')
    ) {
      this.begin(now);
    } else if (intent === 'pause' && status === 'running') {
      this.state = { ...this.state, status: 'paused' };
    } else if (intent === 'reset' && status !== 'waiting') {
      this.nextPeriod(TimerPhase.WORK, phase === TimerPhase.LONG_BREAK);
      return 'applied';
    } else return 'unchanged';
    this.controlVersion++;
    return 'applied';
  }

  private nextPeriod(phase: TimerPhase, newCycle: boolean) {
    this.periodId++;
    this.controlVersion++;
    this.prepare(phase, newCycle);
  }

  private finish(now: number) {
    const { phase, duration, cycle, totalCompleted } = this.state;
    const work = phase === TimerPhase.WORK;
    const completed = cycle.completed + Number(work);
    const total = totalCompleted + Number(work);
    const next = work
      ? completed === cycle.target
        ? TimerPhase.LONG_BREAK
        : TimerPhase.SHORT_BREAK
      : TimerPhase.WORK;
    this.state = { ...this.state, cycle: { ...cycle, completed }, totalCompleted: total };
    const completion = { id: this.periodId, phase, duration, totalCompleted: total };
    this.nextPeriod(next, phase === TimerPhase.LONG_BREAK);

    if (work ? this.config.autoStartBreaks : this.config.autoStartPomodoros) this.begin(now);
    return completion;
  }

  private prepare(phase: TimerPhase, newCycle: boolean) {
    if (newCycle) this.cycleStarted = false;
    const duration = durationFor(phase, this.config);
    const cycle = this.cycleStarted
      ? this.state.cycle
      : { target: this.config.sessionsUntilLongBreak, completed: 0 };
    if (
      this.state.status === 'waiting' &&
      this.state.phase === phase &&
      this.state.duration === duration &&
      this.state.cycle.target === cycle.target
    )
      return;
    this.state = {
      ...this.state,
      phase,
      status: 'waiting',
      duration,
      remainingTime: duration,
      progress: 0,
      cycle,
    };
  }

  private begin(now: number) {
    if (this.state.status === 'waiting') {
      this.cycleStarted = true;
      this.remainingMs = this.state.duration * 1000;
    }
    this.state = { ...this.state, status: 'running' };
    this.deadline = now + this.remainingMs;
  }
}
