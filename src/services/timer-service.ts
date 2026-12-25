import type {
  ConfigurableTimerDriver,
  PublishTimer,
  TimerCompletion,
  TimerConfig,
  TimerControl,
  TimerControls,
  TimerDriver,
  TimerDriverFactory,
  TimerSnapshot,
} from '../types/timer-types';
import { initialSnapshot } from './timer-clock';
import { DEFAULT_TIMER_CONFIG, mergeTimerConfig } from './timer-config';

type Listener<T> = (value: T) => void;

function notify<T>(listeners: Set<Listener<T>>, value: T) {
  for (const listener of listeners) {
    try {
      listener(value);
    } catch (error) {
      console.error('Timer subscription failed', error);
    }
  }
}

/** Present one consistent snapshot regardless of the clock that owns the period. */
export class TimerController<D extends TimerDriver> implements TimerControls {
  private control: TimerControl = { periodId: 1, controlVersion: 0 };
  private snapshot: TimerSnapshot;
  protected readonly driver: D;
  private readonly observers = new Set<Listener<TimerSnapshot>>();

  constructor(
    createDriver: (publish: PublishTimer) => D,
    config: TimerConfig = DEFAULT_TIMER_CONFIG
  ) {
    this.snapshot = initialSnapshot(config);
    this.driver = createDriver((snapshot, control) => {
      this.control = control;
      this.snapshot = snapshot;
      notify(this.observers, snapshot);
    });
  }
  /** Reconcile a resumed window without starting another clock. */
  refresh() {
    return this.driver.refresh();
  }
  /** Attach desktop events before accepting commands from the UI. */
  init() {
    return this.driver.init();
  }
  /** Read the same state that subscribers received. */
  getState() {
    return this.snapshot;
  }
  /** Replay current state so new views need no separate initialization. */
  subscribe(listener: Listener<TimerSnapshot>) {
    this.observers.add(listener);
    listener(this.snapshot);
    return () => this.observers.delete(listener);
  }
  /** Starting a paused period preserves its remaining time. */
  start() {
    return this.driver.execute(
      this.snapshot.status === 'paused' ? 'resume' : 'start',
      this.control
    );
  }
  /** Freeze the active period without completing it. */
  pause() {
    return this.driver.execute('pause', this.control);
  }
  /** Discard the active period without notifying completion observers. */
  reset() {
    return this.driver.execute('reset', this.control);
  }
  /** Release subscriptions without stopping a desktop timer on window reload. */
  destroy() {
    this.driver.destroy();
    this.observers.clear();
  }
}

/** Only a local clock accepts live configuration and owns completion subscribers. */
export class TimerService extends TimerController<ConfigurableTimerDriver> {
  private config: TimerConfig;
  private readonly completions: Set<Listener<TimerCompletion>>;

  constructor(createDriver: TimerDriverFactory, config: Partial<TimerConfig> = {}) {
    const initial = mergeTimerConfig(DEFAULT_TIMER_CONFIG, config);
    const listeners = new Set<Listener<TimerCompletion>>();
    super(
      (publish) => createDriver(initial, publish, (event) => notify(listeners, event)),
      initial
    );
    this.config = initial;
    this.completions = listeners;
  }
  /** Settings show future defaults even during a locked period. */
  getConfig() {
    return { ...this.config };
  }
  /** Keep prior values for invalid patch fields and roll back if the driver rejects the update. */
  async updateConfig(patch: Partial<TimerConfig>) {
    const previous = this.config;
    this.config = mergeTimerConfig(previous, patch);
    try {
      await this.driver.configure(this.config);
    } catch (error) {
      this.config = previous;
      throw error;
    }
  }
  /** Only new natural completions trigger side effects. */
  onComplete(listener: Listener<TimerCompletion>) {
    this.completions.add(listener);
    return () => this.completions.delete(listener);
  }

  /** Release browser-only reminder subscribers with the local clock. */
  override destroy() {
    super.destroy();
    this.completions.clear();
  }
}
