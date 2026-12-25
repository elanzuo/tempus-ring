import { RenderError } from '../types/renderer-types';
import english from './locales/en.json';

// Keep English in the main bundle so a failed resource request cannot hide recovery controls.
const sources: Record<string, URL> = {
  'zh-CN': new URL('./locales/zh-CN.json', import.meta.url),
  'zh-TW': new URL('./locales/zh-TW.json', import.meta.url),
  ja: new URL('./locales/ja.json', import.meta.url),
};
type LocaleData = Record<string, unknown>;

interface I18nConfig {
  defaultLocale: string;
  fallbackLocale: string;
}

class I18n {
  private locales: Map<string, LocaleData> = new Map([['en', english]]);
  private currentLocale = 'en';
  private config: I18nConfig = {
    defaultLocale: 'en',
    fallbackLocale: 'en',
  };

  async init(config?: Partial<I18nConfig>): Promise<void> {
    if (config) {
      this.config = { ...this.config, ...config };
    }

    await Promise.all(
      Object.keys(sources).map(async (locale) => {
        try {
          await this.ensure(locale);
        } catch (error) {
          console.warn('Language unavailable', locale, error);
        }
      })
    );
    this.currentLocale = this.locales.has(this.config.defaultLocale)
      ? this.config.defaultLocale
      : 'en';
  }

  /** Refetch a missing pack without caching a failed module import. */
  async ensure(locale: string, signal?: AbortSignal) {
    if (this.locales.has(locale)) return;
    const url = sources[locale];
    if (!url) throw new RenderError(`Unsupported language: ${locale}`);
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = setTimeout(abort, 5000);
    signal?.addEventListener('abort', abort);
    try {
      if (signal?.aborted) abort();
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new RenderError(`Locale ${locale}: ${response.status}`);
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object' || !('settings' in data))
        throw new RenderError(`Invalid locale: ${locale}`);
      if (!controller.signal.aborted) this.locales.set(locale, data);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }

  /** Include temporarily unavailable languages so saved choices remain visible. */
  getSupportedLocales() {
    return ['en', ...Object.keys(sources)];
  }

  getCurrentLocale(): string {
    return this.currentLocale;
  }

  getAvailableLocales(): string[] {
    return Array.from(this.locales.keys());
  }

  /** Stage the language silently until the entire appearance is ready. */
  activate(locale: string) {
    if (!this.locales.has(locale)) throw new RenderError(`Language unavailable: ${locale}`);
    this.currentLocale = locale;
  }

  /** Dispatch after the matching theme and dial are visible. */
  announce(oldLocale: string) {
    const newLocale = this.currentLocale;
    if (newLocale === oldLocale) return;
    const event = new CustomEvent('localeChange', {
      detail: { oldLocale, newLocale },
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(event);
    }
  }

  /** Allow a saved locale for reminders independent of the visible preview. */
  t(key: string, params?: Record<string, string | number>, locale = this.currentLocale): string {
    const value = this.getValue(key, locale);

    if (typeof value === 'string') {
      return this.interpolate(value, params);
    }

    // Fallback to fallback locale
    if (locale !== this.config.fallbackLocale) {
      const fallbackValue = this.getValue(key, this.config.fallbackLocale);
      if (typeof fallbackValue === 'string') {
        return this.interpolate(fallbackValue, params);
      }
    }

    // Return key as last resort
    console.warn(`Translation missing for key: ${key}`);
    return key;
  }

  private getValue(key: string, locale: string): unknown {
    const localeData = this.locales.get(locale);
    if (!localeData) {
      return undefined;
    }

    const keys = key.split('.');
    let value: unknown = localeData;

    for (const k of keys) {
      if (value && typeof value === 'object' && k in value) {
        value = (value as Record<string, unknown>)[k];
      } else {
        return undefined;
      }
    }

    return value;
  }

  private interpolate(text: string, params?: Record<string, string | number>): string {
    if (!params) {
      return text;
    }

    return text.replace(/\{(\w+)\}/g, (match, key) => {
      const value = params[key];
      return value !== undefined ? String(value) : match;
    });
  }

  // Utility methods for common translations
  formatSessionCount(count: number): string {
    return count === 1
      ? `${count} ${this.t('timer.session')}`
      : `${count} ${this.t('timer.sessions')}`;
  }

  getLocaleName(locale: string): string {
    return this.t(`languages.${locale}`) || locale;
  }

  getThemeName(themeKey: string): string {
    return this.t(`themes.${themeKey}`) || themeKey;
  }
}

// Create singleton instance
export const i18n = new I18n();

// Export translation function for convenience
export const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);

// Export types for external use
export type { I18nConfig };

// Default export
export default i18n;
