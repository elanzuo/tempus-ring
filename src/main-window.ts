import { watchUpdates } from './services/updates';
import './styles/global.css';
import { ControlPanel } from './components/control-panel';
import { SettingsPanel } from './components/settings-panel';
import { ThemeSwitcher } from './components/theme-switcher';
import { TimerDisplay } from './components/timer-display';
import { AppearanceCoordinator } from './factories/appearance-coordinator';
import { createRuntime } from './factories/runtime-factory';
import { i18n } from './i18n';
import type { SettingsService } from './services/settings-service';
import { ThemeManager } from './services/theme-manager';
import { renderIcons } from './utils/icons';

export class TempusRingApp {
  private readonly themeManager = new ThemeManager();
  private readonly runtime = createRuntime();
  private closed = false;
  private settings!: SettingsService;

  // UI Components
  private timerDisplay: TimerDisplay | undefined;
  private controlPanel: ControlPanel | undefined;
  private settingsPanel: SettingsPanel | undefined;
  private themeSwitcher: ThemeSwitcher | undefined;

  async initialize(): Promise<void> {
    try {
      // Initialize i18n system
      await i18n.init();

      this.setupEventHandlers();
      await this.mountComponents();

      console.log('Tempus Ring initialized successfully');
    } catch (error) {
      console.error('Failed to initialize Tempus Ring:', error);
      this.showErrorMessage('Failed to initialize application');
    }
  }

  private async mountComponents() {
    const appContainer = document.querySelector('#app');
    if (!appContainer) {
      throw new Error('App container not found');
    }

    appContainer.innerHTML = `
      <div class="min-h-screen flex items-center justify-center transition-colors duration-300 relative">
        <!-- Settings button on the right -->
        <button id="settings-button" type="button" disabled class="button button--settings fixed top-1 right-1">
          <span class="button__icon"><i data-lucide="settings"></i></span>
        </button>

        <!-- Theme switcher on the left -->
        <div id="theme-switcher" class="fixed top-1 left-1"></div>

        <div class="flex flex-col items-center gap-2">
          <div id="timer-display"></div>
          <div id="control-panel"></div>
        </div>
        <div id="settings-panel" class="hidden"></div>
      </div>
    `;

    // Initialize components
    const timerDisplayContainer = document.getElementById('timer-display');
    const controlPanelContainer = document.getElementById('control-panel');
    const settingsButton = appContainer.querySelector<HTMLButtonElement>('#settings-button');
    const settingsPanelContainer = document.getElementById('settings-panel');
    const themeSwitcherContainer = document.getElementById('theme-switcher');

    if (
      timerDisplayContainer &&
      controlPanelContainer &&
      settingsButton &&
      settingsPanelContainer &&
      themeSwitcherContainer
    ) {
      renderIcons(settingsButton);
      if ('__TAURI_INTERNALS__' in window) {
        void watchUpdates(({ version, phase }) =>
          settingsButton.classList.toggle(
            'update-dot',
            !!version && ['available', 'ready', 'busy', 'installFailed'].includes(phase)
          )
        ).catch((error) => console.error('Update indicator failed', error));
      }

      // Initialize Timer Display
      this.timerDisplay = new TimerDisplay({
        container: timerDisplayContainer,
        timerService: this.runtime.timer,
        themeManager: this.themeManager,
        onFailure: (cause) => void this.settings.dialFailed(cause),
      });

      const appearance = new AppearanceCoordinator(this.themeManager, this.timerDisplay.face);
      this.settings = this.runtime.createSettings(appearance);
      await this.runtime.timer.init();

      if (this.closed) return;
      await this.settings.initialize();
      if (this.closed) return;

      // Initialize Control Panel
      this.controlPanel = new ControlPanel({
        container: controlPanelContainer,
        timerService: this.runtime.timer,
      });

      // Initialize Settings Panel
      this.settingsPanel = new SettingsPanel({
        launcher: settingsButton,
        bannerHost: document.body,
        settings: this.settings,
        host: this.runtime.createSettingsHost(this.settings, {
          container: settingsPanelContainer,
          launcher: settingsButton,
          themeSwitcher: themeSwitcherContainer,
        }),
      });

      // Initialize Theme Switcher
      this.themeSwitcher = new ThemeSwitcher({
        container: themeSwitcherContainer,
        settings: this.settings,
        themeManager: this.themeManager,
      });

      console.log('UI components initialized successfully');
    }
  }

  private setupEventHandlers(): void {
    window.addEventListener('beforeunload', this.cleanup);
  }

  private showErrorMessage(message: string): void {
    const appContainer = document.querySelector('#app');
    if (appContainer) {
      appContainer.innerHTML = `
        <div class="min-h-screen flex items-center justify-center bg-background text-foreground">
          <div class="text-center">
            <h1 class="text-2xl font-bold mb-4 text-destructive">Error</h1>
            <p class="text-muted-foreground">${message}</p>
            <button onclick="window.location.reload()" class="mt-4 px-4 py-2 bg-primary text-primary-foreground rounded hover:bg-primary/90">
              Retry
            </button>
          </div>
        </div>
      `;
    }
  }

  private readonly cleanup = () => {
    this.closed = true;
    window.removeEventListener('beforeunload', this.cleanup);
    this.settings?.destroy();
    this.runtime.destroy();

    // Cleanup UI components
    if (this.timerDisplay) {
      this.timerDisplay.destroy();
      this.timerDisplay = undefined;
    }

    if (this.controlPanel) {
      this.controlPanel.destroy();
      this.controlPanel = undefined;
    }

    if (this.settingsPanel) {
      this.settingsPanel.destroy();
      this.settingsPanel = undefined;
    }

    if (this.themeSwitcher) {
      this.themeSwitcher.destroy();
      this.themeSwitcher = undefined;
    }
    this.themeManager.destroy();
  };
}
