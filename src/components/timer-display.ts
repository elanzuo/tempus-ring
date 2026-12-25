import type { ThemeManager } from '../services/theme-manager';
import { TimerPhase, type TimerSnapshot } from '../types';
import type { TimerControls } from '../types/timer-types';
import { createAnalogRenderer } from './renderers/analog-renderer';
import { TimerFace } from './timer-face';

export interface TimerDisplayConfig {
  container: HTMLElement;
  timerService: TimerControls;
  themeManager: ThemeManager;
  onFailure: (cause: unknown) => void;
}

/** The digital readout stays available independently of the graphical dial. */
export class TimerDisplay {
  private readonly layout = document.createElement('div');
  private readonly time = document.createElement('div');
  private readonly dots = document.createElement('div');
  readonly face: TimerFace;
  private readonly stopTheme: () => void;
  private readonly unsubscribe: () => void;
  private refreshing = false;
  private closed = false;

  constructor(private readonly config: TimerDisplayConfig) {
    const slot = document.createElement('div');
    slot.className = 'timer-face-slot';
    this.dots.className = 'timer-session-dots';
    this.dots.id = 'session-dots-container';
    this.layout.className = 'timer-layout-minimal';
    this.time.className = 'timer-time-large';
    this.layout.append(slot, this.time, this.dots);
    config.container.replaceChildren(this.layout);
    this.face = new TimerFace(slot, createAnalogRenderer, config.onFailure);
    this.layoutTheme();
    this.unsubscribe = config.timerService.subscribe(this.paint);
    this.stopTheme = config.themeManager.onChange(this.layoutTheme);
    document.addEventListener('visibilitychange', this.restore);
    window.addEventListener('focus', this.restore);
  }

  private readonly layoutTheme = () => {
    const name = this.config.themeManager.getCurrentThemeName();
    this.config.container.className = name === 'cloudlight' ? '' : 'app-container';
  };

  private readonly restore = async () => {
    if (document.hidden || this.refreshing || this.closed) return;
    this.refreshing = true;
    try {
      await this.config.timerService.refresh();
    } catch (error) {
      console.error('Clock synchronization failed', error);
    } finally {
      this.refreshing = false;
      if (!this.closed) this.paint(this.config.timerService.getState());
    }
  };

  private readonly paint = (snapshot: TimerSnapshot) => {
    const { remainingTime, phase, status, cycle, progress } = snapshot;
    const time = [Math.floor(remainingTime / 60), remainingTime % 60]
      .map((value) => String(value).padStart(2, '0'))
      .join(':');
    this.layout.dataset.phase = phase;
    this.layout.dataset.status = status;
    this.time.textContent = time;
    if (this.dots.childElementCount !== cycle.target) {
      this.dots.replaceChildren();
      for (let i = 0; i < cycle.target; i++) {
        const dot = document.createElement('div');
        dot.dataset.sessionIndex = String(i);
        this.dots.append(dot);
      }
    }
    const working = phase === TimerPhase.WORK && status !== 'waiting';
    for (const [index, dot] of Array.from(this.dots.children).entries()) {
      const current = working && index === cycle.completed;
      dot.className = `timer-dot ${index < cycle.completed ? 'completed' : current ? 'current' : 'remaining'}`;
    }
    this.face.render({ progress, status, phase, timeText: time });
  };

  /** Release both the clock and its subscriptions before removing the layout. */
  destroy() {
    this.closed = true;
    this.unsubscribe();
    this.stopTheme();
    document.removeEventListener('visibilitychange', this.restore);
    window.removeEventListener('focus', this.restore);
    this.face.destroy();
    this.config.container.replaceChildren();
  }
}
