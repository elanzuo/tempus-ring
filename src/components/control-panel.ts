import { i18n } from '../i18n';
import type { TimerControls } from '../types/timer-types';
import { renderIcons } from '../utils/icons';

export interface ControlPanelConfig {
  container: HTMLElement;
  timerService: TimerControls;
}

function button(id: string, icon: string, variants: string[] = []) {
  const node = document.createElement('button');
  node.id = id;
  node.type = 'button';
  node.className = 'timer-button-minimal';
  for (const variant of variants) node.classList.add(variant);
  const glyph = document.createElement('i');
  glyph.dataset.lucide = icon;
  glyph.className = 'w-6 h-6';
  node.append(glyph);
  return node;
}

/** Theme changes only restyle the controls, preserving focus and event handlers. */
export class ControlPanel {
  private readonly unsubscribe: () => void;
  private readonly events = new AbortController();
  private readonly start: HTMLButtonElement;
  private readonly pause: HTMLButtonElement;
  private readonly reset: HTMLButtonElement;

  constructor(private readonly config: ControlPanelConfig) {
    const { container, timerService } = config;
    this.start = button('start-btn', 'play');
    this.pause = button('pause-btn', 'pause', ['pause']);
    this.reset = button('reset-btn', 'rotate-cw', ['reset']);
    container.className = 'control-panel-minimal';
    container.replaceChildren(this.reset, this.start, this.pause);
    renderIcons(container);

    const options = { signal: this.events.signal };
    this.start.addEventListener(
      'click',
      () => {
        void timerService.start().catch((error) => console.error('Error starting timer:', error));
      },
      options
    );
    this.pause.addEventListener(
      'click',
      () => {
        void timerService.pause().catch((error) => console.error('Error pausing timer:', error));
      },
      options
    );
    this.reset.addEventListener(
      'click',
      () => {
        void timerService.reset().catch((error) => console.error('Error resetting timer:', error));
      },
      options
    );

    window.addEventListener('localeChange', this.refreshLabels, options);

    this.unsubscribe = timerService.subscribe(({ status }) => {
      if (container.dataset.controlStatus === status) return;
      container.dataset.controlStatus = status;
      this.reset.disabled = status === 'waiting';
      this.refreshLabels();
    });
    this.refreshLabels();
  }

  private readonly refreshLabels = () => {
    const status = this.config.container.dataset.controlStatus;
    const startLabel = i18n.t(status === 'paused' ? 'timer.resume' : 'timer.start');
    const pauseLabel = i18n.t('timer.pause');
    const resetLabel = i18n.t('timer.reset');
    this.start.setAttribute('aria-label', startLabel);
    this.start.title = startLabel;
    this.pause.setAttribute('aria-label', pauseLabel);
    this.pause.title = pauseLabel;
    this.reset.setAttribute('aria-label', resetLabel);
    this.reset.title = resetLabel;
  };

  /** Release handlers before detaching the controls. */
  destroy(): void {
    this.unsubscribe();
    this.events.abort();
    this.config.container.removeAttribute('data-control-status');
    this.config.container.replaceChildren();
  }
}
