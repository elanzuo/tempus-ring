import '@/styles/settings-panel.css';
import type { SettingsService } from '../services/settings-service';
import type { ReminderControls } from '../types/reminder-types';
import type { SettingsSnapshot } from '../types/settings-types';
import { THEME_NAMES } from '../types/theme-types';
import { SettingsForm } from './settings-form';
import type { SettingsHost } from './settings-panel';

export interface EditorElements {
  container: HTMLElement;
  launcher: HTMLButtonElement;
  themeSwitcher: HTMLElement;
}

/** Keep modal focus, dismissals and translation inside the browser window. */
export class WebSettingsHost implements SettingsHost {
  private readonly form: SettingsForm;
  private opened = false;
  constructor(
    private readonly settings: SettingsService,
    private readonly elements: EditorElements,
    notifications: ReminderControls
  ) {
    const { container } = elements;
    this.form = new SettingsForm(Object.values(THEME_NAMES), notifications, {
      change: (patch) => void settings.updateDraft(patch),
      save: () => void settings.save(),
      retry: () => void settings.retryApply(),
      discard: () => void settings.discard(),
      cancel: this.hide,
    });
    const modal = document.createElement('div');
    modal.className = 'settings-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    this.form.mount(modal);
    container.className = 'settings-modal-overlay hidden flex items-center justify-center';
    container.replaceChildren(modal);
    container.onclick = (e) => {
      if (e.target === container) this.hide();
    };

    window.addEventListener('keydown', this.escape);
    window.addEventListener('localeChange', this.translate);
  }
  private escape = (event: KeyboardEvent) => {
    if (this.opened && event.key === 'Escape') this.hide();
  };
  private hide = () => void this.settings.cancel();
  private translate = () => this.form.translate();

  /** Begin a draft only when the service allows editing. */
  requestOpen() {
    this.settings.beginEdit();
  }

  /** Restore focus to the launcher after the inline editor closes. */
  render(state: SettingsSnapshot) {
    const { container, launcher, themeSwitcher } = this.elements;
    const wasOpen = this.opened;
    this.opened = !!state.draft;
    container.classList.toggle('hidden', !this.opened);
    launcher.hidden = this.opened;
    themeSwitcher.hidden = this.opened;
    this.form.render(state);
    if (wasOpen && !this.opened) launcher.focus();
  }

  /** Release listeners before removing the modal. */
  destroy() {
    window.removeEventListener('keydown', this.escape);
    window.removeEventListener('localeChange', this.translate);
    this.elements.container.onclick = null;
    this.elements.container.replaceChildren();
  }
}
