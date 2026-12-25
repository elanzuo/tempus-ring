import type { TimerPhase, TimerStatus } from './timer-types';

export interface RenderFrame {
  readonly progress: number;
  readonly timeText: string;
  readonly phase: TimerPhase;
  readonly status: TimerStatus;
}

export interface TimerRenderer {
  render(frame: RenderFrame): void;
  destroy(): void;
}

export class RenderError extends Error {
  override name = 'RenderError';
  constructor(
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
  }
}
