import type { ThemeDefinition, ThemeName } from '../types';
import { THEME_NAMES } from '../types';
import { RenderError } from '../types/renderer-types';

export class ThemeManager {
  private readonly listeners = new Set<() => void>();

  /** Observe committed changes only, never partially prepared appearances. */
  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private currentTheme: ThemeName = THEME_NAMES.CLOUDLIGHT;
  private loadedStyleSheets: Set<string> = new Set();

  private themes: Record<ThemeName, ThemeDefinition> = {
    [THEME_NAMES.CLOUDLIGHT]: {
      name: THEME_NAMES.CLOUDLIGHT,
      cssVariables: {
        '--primary-color': '#18181b',
        '--secondary-color': '#94a3b8',
        '--background-color': '#f1f3f6',
        '--text-color': '#18181b',
        '--accent-color': '#e53935',
      },
      styleSheet: new URL('../styles/themes/cloudlight.css', import.meta.url).href,
    },

    [THEME_NAMES.DAWN_DUSK]: {
      name: THEME_NAMES.DAWN_DUSK,
      cssVariables: {
        '--primary-color': '#5f5686',
        '--secondary-color': '#ad6480',
        '--background-color': '#f4f1f3',
        '--text-color': '#342d45',
        '--accent-color': '#d47353',
      },
      styleSheet: new URL('../styles/themes/dawn-dusk.css', import.meta.url).href,
    },

    [THEME_NAMES.NIGHTFALL]: {
      name: THEME_NAMES.NIGHTFALL,
      cssVariables: {
        '--primary-color': '#6366f1',
        '--secondary-color': '#8b5cf6',
        '--background-color': '#0f172a',
        '--text-color': '#f8fafc',
        '--accent-color': '#a855f7',
      },
      styleSheet: new URL('../styles/themes/nightfall.css', import.meta.url).href,
    },
  };

  /** Prepare resources independently so stale previews never change visible styles. */
  async prepare(name: ThemeName, signal: AbortSignal) {
    const href = this.themes[name].styleSheet;
    if (this.loadedStyleSheets.has(href)) return;
    return new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      const cleanup = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        link.onload = null;
        link.onerror = null;
      };
      const fail = (message: string) => {
        cleanup();
        link.remove();
        reject(new RenderError(message));
      };
      const abort = () => fail('Stylesheet discarded');
      const timeout = window.setTimeout(() => fail(`Stylesheet timed out: ${name}`), 5000);
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort);
      link.rel = 'stylesheet';
      link.href = href;
      link.onload = () => {
        cleanup();
        this.loadedStyleSheets.add(href);
        resolve();
      };
      link.onerror = () => fail(`Failed to load stylesheet: ${href}`);
      document.head.append(link);
    });
  }

  /** Update the root silently until the matching dial and language are committed. */
  activate(name: ThemeName) {
    const from = this.currentTheme;
    const root = document.documentElement;
    const oldClass = root.className;
    const oldStyle = root.style.cssText;
    try {
      this.applyCSSVariables(this.themes[name].cssVariables);
      root.classList.remove(...this.getThemeNames().map((theme) => `theme-${theme}`));
      root.classList.add(`theme-${name}`);
      this.currentTheme = name;
    } catch (cause) {
      root.className = oldClass;
      root.style.cssText = oldStyle;
      this.currentTheme = from;
      throw new RenderError('Theme commit failed', cause);
    }
  }

  /** Notify observers only after a successful joint commit. */
  announce(from: ThemeName) {
    if (from === this.currentTheme) return;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.error('Theme listener failed', error);
      }
    }
  }

  getCurrentThemeName(): ThemeName {
    return this.currentTheme;
  }

  getThemeDefinition(themeName?: ThemeName): ThemeDefinition {
    const targetTheme = themeName || this.currentTheme;
    return this.themes[targetTheme];
  }

  getThemeNames(): ThemeName[] {
    return Object.keys(this.themes) as ThemeName[];
  }

  hasTheme(themeName: string): themeName is ThemeName {
    return this.getThemeNames().some((name) => name === themeName);
  }

  private applyCSSVariables(variables: Record<string, string>): void {
    const root = document.documentElement;

    for (const [property, value] of Object.entries(variables)) {
      root.style.setProperty(property, value);
    }
  }

  destroy(): void {
    this.listeners.clear();
    // Remove all loaded stylesheets
    for (const href of this.loadedStyleSheets) {
      const link = document.querySelector(`link[href="${href}"]`);
      if (link) {
        link.remove();
      }
    }
    this.loadedStyleSheets.clear();
  }
}
