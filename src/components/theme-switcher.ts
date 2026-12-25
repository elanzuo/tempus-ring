import { i18n } from '../i18n';
import type { SettingsService } from '../services/settings-service';
import type { ThemeManager } from '../services/theme-manager';
import { renderIcons } from '../utils/icons';

/** Quick switches are explicit saves and remain available while the timer runs. */
export class ThemeSwitcher {
  private button = document.createElement('button');
  private unsubscribe: (() => void)[];
  private busy = false;
  constructor(
    private config: {
      container: HTMLElement;
      themeManager: ThemeManager;
      settings: SettingsService;
    }
  ) {
    const { container, settings } = config;
    container.classList.add('theme-switcher');
    this.button.type = 'button';
    this.button.className = 'button button--theme';
    this.button.innerHTML = '<span class="button__icon"><i data-lucide="palette"></i></span>';
    renderIcons(this.button);
    container.replaceChildren(this.button);
    this.button.onclick = () => {
      const next = this.next();
      if (next) void settings.switchTheme(next);
    };
    this.unsubscribe = [
      settings.subscribe((state) => {
        this.busy = state.status !== 'closed' || state.busy || state.retrying.length > 0;
        this.refresh();
      }),
    ];
    window.addEventListener('localeChange', this.refresh);
    this.refresh();
  }
  private next() {
    const { themeManager } = this.config;
    const names = themeManager.getThemeNames();
    return names[(names.indexOf(themeManager.getCurrentThemeName()) + 1) % names.length];
  }
  private refresh = () => {
    this.button.disabled = this.busy;
    this.button.setAttribute('aria-label', i18n.t('theme.switch'));
    this.button.title = i18n.t('theme.switchTo', {
      themeName: i18n.getThemeName(this.next() ?? ''),
    });
  };
  /** Detach state listeners when the app is torn down. */
  destroy() {
    for (const stop of this.unsubscribe) stop();
    window.removeEventListener('localeChange', this.refresh);
    this.button.remove();
  }
}
