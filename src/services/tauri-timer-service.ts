import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  PublishTimer,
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
  private closed = false;
  constructor(private readonly publish: PublishTimer) {}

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
    // Rust owns reminder delivery. Late replies must never rewind the display.
    if (update.revision <= this.revision) return;
    this.revision = update.revision;
    this.publish(update.snapshot, update.control);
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
