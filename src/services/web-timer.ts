import type {
  PublishTimer,
  TimerCompletion,
  TimerConfig,
  TimerControl,
  TimerDriver,
  TimerIntent,
} from '../types/timer-types';
import { type ClockAction, TimerClock } from './timer-clock';

/** Schedule wakeups without making the callback order part of the timing rules. */
export class WebTimer implements TimerDriver {
  private readonly clock: TimerClock;
  private timeout: number | undefined;

  constructor(
    config: TimerConfig,
    private readonly publish: PublishTimer,
    private readonly complete: (event: TimerCompletion) => void
  ) {
    this.clock = new TimerClock(config);
  }

  private dispatch(action: ClockAction) {
    const { update, error, changed, delay } = this.clock.process(action, performance.now());
    window.clearTimeout(this.timeout);
    if (delay !== undefined)
      this.timeout = window.setTimeout(() => this.dispatch({ intent: 'read' }), delay);
    if (changed) this.publish(update.snapshot, update.control);
    if (update.completion) this.complete(update.completion);
    if (error) throw error;
    return update.outcome;
  }

  async init() {}
  /** Reconcile a suspended tab through the same path as a scheduled wakeup. */
  async refresh() {
    this.dispatch({ intent: 'read' });
  }
  /** Use the target captured before settling an overdue period. */
  async execute(intent: TimerIntent, target: TimerControl) {
    return this.dispatch({ intent, target });
  }
  /** The clock is the only owner of accepted configuration. */
  getConfig() {
    return this.clock.getConfig();
  }
  /** Settle the previous policy before replacing it. */
  async configure(config: TimerConfig) {
    this.dispatch({ intent: 'configure', config });
  }
  destroy() {
    window.clearTimeout(this.timeout);
  }
}

/** Give each web runtime its own clock and wakeup schedule. */
export function createWebDriver(
  config: TimerConfig,
  publish: PublishTimer,
  complete: (event: TimerCompletion) => void
) {
  return new WebTimer(config, publish, complete);
}
