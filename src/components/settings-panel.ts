import '@/styles/settings-panel.css';
import { i18n } from '../i18n';
import type { SettingsService } from '../services/settings-service';
import type { SettingsSnapshot } from '../types/settings-types';

export interface SettingsHost {
  requestOpen(): void;
  render(state: SettingsSnapshot): void;
  destroy(): void;
}

interface SettingsPanelConfig {
  launcher: HTMLButtonElement;
  bannerHost: HTMLElement;
  settings: SettingsService;
  host: SettingsHost;
}

/** Coordinate the launcher and status banner without owning either editor. */
export class SettingsPanel {
  private readonly unsubscribe: () => void;
  private readonly banner = document.createElement('div');
  private latest?: SettingsSnapshot;

  constructor(private readonly config: SettingsPanelConfig) {
    this.banner.className = 'settings-feedback settings-feedback--banner';
    this.banner.setAttribute('role', 'alert');
    config.bannerHost.append(this.banner);
    config.launcher.addEventListener('click', this.show);
    window.addEventListener('keydown', this.keydown);
    window.addEventListener('localeChange', this.translate);
    this.unsubscribe = config.settings.subscribe(this.render);
  }

  private keydown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === ',') {
      event.preventDefault();
      this.show();
      return;
    }
  };
  private translate = () => {
    if (this.latest) this.syncBanner(this.latest);
  };

  private show = () => this.config.host.requestOpen();

  private syncBanner(state: SettingsSnapshot) {
    const issue = state.error?.code ?? (state.failures.length ? 'apply' : null);
    this.banner.hidden = !!state.draft || !issue;
    this.banner.textContent = this.banner.hidden ? '' : i18n.t(`settings.feedback.${issue}`);
  }

  private render = (state: SettingsSnapshot) => {
    const { launcher, host } = this.config;
    this.latest = state;
    launcher.disabled = state.busy || state.retrying.length > 0;
    this.syncBanner(state);

    host.render(state);
  };

  /** Remove global shortcuts and notices when the window is unloaded. */
  destroy() {
    this.unsubscribe();
    this.config.host.destroy();
    this.config.launcher.removeEventListener('click', this.show);
    window.removeEventListener('keydown', this.keydown);
    window.removeEventListener('localeChange', this.translate);
    this.banner.remove();
  }
}
