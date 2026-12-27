import '@/styles/settings-window.css';
import { getVersion } from '@tauri-apps/api/app';
import { SettingsForm } from './components/settings-form';
import { i18n } from './i18n';
import {
  createSettingsWindowClient,
  deserializeSettingsSnapshot,
  type SettingsWindowClient,
  type SettingsWindowStatePayload,
} from './services/settings-window-bridge';
import type { ReminderControls, ReminderPermission } from './types/reminder-types';
import { THEME_NAMES, type ThemeName } from './types/theme-types';

/** Host the redesigned SettingsForm inside the dedicated Tauri settings window. */
export class SettingsWindowApp {
  private readonly themes = Object.values(THEME_NAMES);
  private readonly client: SettingsWindowClient;
  private form: SettingsForm | undefined;
  private permission: ReminderPermission = 'unknown';
  private unlistenState: (() => void) | undefined;
  private activeTheme: ThemeName | undefined;
  private pending?: AbortController;
  private sequence = 0;
  private closed = false;
  private revealing = false;

  constructor(client: SettingsWindowClient = createSettingsWindowClient()) {
    this.client = client;
  }

  /** Register state reception before asking the main window for the current draft. */
  async initialize(): Promise<void> {
    await i18n.init();
    if (this.closed) return;
    const initialTheme = new URLSearchParams(window.location.search).get('theme');
    this.activateTheme(this.themes.find((name) => name === initialTheme) ?? THEME_NAMES.CLOUDLIGHT);
    const appContainer = document.querySelector<HTMLElement>('#app');
    if (!appContainer) throw new Error('App container not found');

    document.documentElement.classList.add('settings-window-root');
    document.body.classList.add('settings-window-body');

    const shell = document.createElement('div');
    shell.className = 'settings-window-shell';
    appContainer.replaceChildren(shell);

    const notifications: ReminderControls = {
      getPermission: () => this.permission,
      testNotification: () => this.client.sendAction({ type: 'testNotification' }),
    };

    this.form = new SettingsForm(this.themes, notifications, {
      change: (patch) => void this.client.sendAction({ type: 'change', patch }),
      save: () => void this.client.sendAction({ type: 'save' }),
      retry: () => void this.client.sendAction({ type: 'retry' }),
      discard: () => void this.client.sendAction({ type: 'discard' }),
      cancel: () => void this.client.sendAction({ type: 'cancel' }),
    });
    this.form.mount(shell);
    // Keep WebKit from focusing the first navigation button when the window becomes key.
    shell.tabIndex = -1;
    shell.focus({ preventScroll: true });
    if ('__TAURI_INTERNALS__' in window) {
      void getVersion()
        .then((version) => this.form?.setVersion(version))
        .catch((error) => console.warn('Using web build version in settings', error));
    }

    window.addEventListener('keydown', this.onKeydown);
    window.addEventListener('beforeunload', this.destroy);

    try {
      const unlisten = await this.client.onState((payload) => {
        void this.applyState(payload);
      });
      if (this.closed) return unlisten();
      this.unlistenState = unlisten;
      await this.client.sendReady();
    } catch (error) {
      console.error('Failed to connect settings window to main window', error);
      const feedback = shell.querySelector<HTMLElement>('.settings-feedback');
      if (feedback) {
        feedback.textContent = `${i18n.t('common.error')}: ${error instanceof Error ? error.message : String(error)}`;
      }
      await this.revealOnce();
    }
  }

  private async revealOnce() {
    if (this.closed || this.revealing) return;
    this.revealing = true;
    try {
      await this.client.reveal();
    } catch (error) {
      this.revealing = false;
      console.error('Failed to reveal settings window', error);
    }
  }

  private async applyState(payload: SettingsWindowStatePayload): Promise<void> {
    if (this.closed || !this.form || payload.sequence <= this.sequence) return;
    this.sequence = payload.sequence;
    this.permission = payload.permission;
    const snapshot = deserializeSettingsSnapshot(payload.snapshot);
    const applied = await this.syncAppearance(
      snapshot.appearance.theme,
      snapshot.appearance.language
    );
    if (!applied || applied.aborted) return;
    this.form.render(snapshot);
    document.title = `${i18n.t('settings.title')} — Tempus Ring`;
    await this.revealOnce();
  }

  // The form uses bundled palette tokens; dial assets belong to the main window.
  private activateTheme(theme: ThemeName) {
    if (this.activeTheme === theme) return;
    const root = document.documentElement;
    if (this.activeTheme) root.classList.remove(`theme-${this.activeTheme}`);
    root.classList.add(`theme-${theme}`);
    this.activeTheme = theme;
  }

  private async syncAppearance(theme: ThemeName, language: string) {
    this.pending?.abort();
    const controller = new AbortController();
    this.pending = controller;
    const { signal } = controller;
    this.activateTheme(theme);
    if (language === i18n.getCurrentLocale()) return signal;
    try {
      await i18n.ensure(language, signal);
      if (signal.aborted) return;
      i18n.activate(language);
      this.form?.translate();
    } catch (error) {
      if (signal.aborted) return;
      console.error('Failed to apply locale in settings window', language, error);
    }
    return signal;
  }

  private readonly onKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      void this.client.sendAction({ type: 'cancel' });
    }
  };

  readonly destroy = () => {
    if (this.closed) return;
    this.closed = true;
    this.pending?.abort();
    window.removeEventListener('keydown', this.onKeydown);
    window.removeEventListener('beforeunload', this.destroy);
    this.unlistenState?.();
    this.unlistenState = undefined;
  };
}
