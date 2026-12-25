export enum TimerPhase {
  WORK = 'work',
  SHORT_BREAK = 'short_break',
  LONG_BREAK = 'long_break',
}

export interface TimerConfig {
  workDuration: number; // seconds (default: 1500 = 25min)
  shortBreakDuration: number; // seconds (default: 300 = 5min)
  longBreakDuration: number; // seconds (default: 900 = 15min)
  sessionsUntilLongBreak: number; // default: 4
  autoStartBreaks: boolean;
  autoStartPomodoros: boolean;
}

export type TimerStatus = 'waiting' | 'running' | 'paused';

export interface TimerSnapshot {
  readonly phase: TimerPhase;
  readonly status: TimerStatus;
  readonly duration: number;
  readonly remainingTime: number;
  readonly progress: number;
  readonly cycle: { readonly target: number; readonly completed: number };
  readonly totalCompleted: number;
}

export interface TimerCompletion {
  readonly id: number;
  readonly phase: TimerPhase;
  readonly duration: number;
  readonly totalCompleted: number;
}

export interface TimerControl {
  readonly periodId: number;
  readonly controlVersion: number;
}

export type TimerIntent = 'start' | 'resume' | 'pause' | 'reset';
export type TimerOutcome = 'applied' | 'unchanged' | 'stale';
export interface TimerUpdate {
  snapshot: TimerSnapshot;
  control: TimerControl;
  outcome: TimerOutcome;
  completion?: TimerCompletion;
}

export type PublishTimer = (snapshot: TimerSnapshot, control: TimerControl) => void;

/** Views can operate the clock without changing its configuration or lifetime. */
export interface TimerControls {
  getState(): TimerSnapshot;
  subscribe(listener: (snapshot: TimerSnapshot) => void): () => void;
  refresh(): Promise<void>;
  start(): Promise<TimerOutcome>;
  pause(): Promise<TimerOutcome>;
  reset(): Promise<TimerOutcome>;
}

export interface TimerDriver {
  init(): Promise<void>;
  refresh(): Promise<void>;
  execute(intent: TimerIntent, target: TimerControl): Promise<TimerOutcome>;
  destroy(): void;
}

export interface ConfigurableTimerDriver extends TimerDriver {
  configure(config: TimerConfig): Promise<void>;
}

export type TimerDriverFactory = (
  config: TimerConfig,
  publish: PublishTimer,
  complete: (event: TimerCompletion) => void
) => ConfigurableTimerDriver;
