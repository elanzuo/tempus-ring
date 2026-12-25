import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  PublishTimer,
  TimerCompletion,
  TimerControl,
  TimerDriver,
  TimerIntent,
  TimerUpdate,
} from '../types/timer-types';

interface NativeUpdate extends TimerUpdate {
  revision: number;
}

/** Native actions and tray changes share a revisioned event stream. */
export class TauriTimerService implements TimerDriver {
  private unlisten?: UnlistenFn;
  private revision = -1;
  private completedId = 0;
  private closed = false;
  constructor(
    private readonly publish: PublishTimer,
    private readonly complete?: (event: TimerCompletion) => void
  ) {}

  /** Reconcile a resumed window without starting another clock. */
  async refresh() {
    this.accept(await invoke<NativeUpdate>('get_timer_state', {}));
  }
  async init() {
    this.unlisten = await listen<NativeUpdate>('timer-update', ({ payload }) =>
      this.accept(payload)
    );
    if (this.closed) {
      this.unlisten();
      return;
    }
    try {
      await this.refresh();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  private accept(update: NativeUpdate) {
    if (this.closed) return;
    // A command reply may overtake an older natural completion. Deliver the
    // completion once without rolling the display back to its old snapshot.
    if (update.revision > this.revision) {
      this.revision = update.revision;
      this.publish(update.snapshot, update.control);
    }
    if (this.complete && update.completion && update.completion.id > this.completedId) {
      this.completedId = update.completion.id;
      this.complete(update.completion);
    }
  }

  /** Capture the displayed control before crossing the asynchronous IPC seam. */
  async execute(intent: TimerIntent, target: TimerControl) {
    const update = await invoke<NativeUpdate>('control_timer', { intent, target });
    this.accept(update);
    return update.outcome;
  }
  destroy() {
    this.closed = true;
    this.unlisten?.();
  }
}
