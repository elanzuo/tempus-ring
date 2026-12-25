import { SettingsError, type UserPreferences } from '../types/settings-types';
import { THEME_NAMES } from '../types/theme-types';
import { DEFAULT_TIMER_CONFIG, validTimerField } from './timer-config';

const LANGUAGES = ['en', 'zh-CN', 'zh-TW', 'ja'];

/** Resolve regional variants before the generic language fallback. */
export function systemLanguage(tag = globalThis.navigator?.language ?? 'en') {
  const normalized = tag.replace(/_/g, '-').toLowerCase();
  if (/^zh-(hant|hk|mo|tw)(-|$)/.test(normalized)) return 'zh-TW';
  return LANGUAGES.find((code) => code.split('-')[0] === normalized.split('-')[0]) ?? 'en';
}

/** Defaults are in seconds, including when the editor displays minutes. */
export function defaults(language = systemLanguage()): UserPreferences {
  return {
    theme: 'cloudlight',
    language,
    ...DEFAULT_TIMER_CONFIG,
    soundEnabled: true,
    notificationsEnabled: true,
    volume: 0.7,
  };
}

/** Accept both native and browser field names without discarding valid siblings. */
export function normalizePreferences(data: Record<string, unknown>, language = systemLanguage()) {
  return readFields(data, defaults(language), false);
}

/** Imports must not overwrite saved preferences with repaired or missing fields. */
export function parseImportedPreferences(input: unknown): UserPreferences {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new SettingsError('invalid');
  return readFields({ ...input }, defaults(), true);
}

function readFields(data: Record<string, unknown>, result: UserPreferences, strict: boolean) {
  for (const key of Object.keys(result) as (keyof UserPreferences)[]) {
    const snake = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    // Native backup deserialization rejects duplicate aliases for the same field.
    if (strict && snake !== key && key in data && snake in data) throw new SettingsError('invalid');
    const value = key in data ? data[key] : data[snake];
    if (isValid(key, value)) Object.assign(result, { [key]: value });
    else if (strict) throw new SettingsError('invalid');
  }
  return result;
}

function isValid(key: keyof UserPreferences, value: unknown) {
  switch (key) {
    case 'theme':
      return Object.values(THEME_NAMES).some((name) => name === value);
    case 'language':
      return typeof value === 'string' && LANGUAGES.includes(value);
    case 'volume':
      return typeof value === 'number' && value >= 0 && value <= 1;
    case 'soundEnabled':
    case 'notificationsEnabled':
      return typeof value === 'boolean';
    default:
      return validTimerField(key, value, 'saved');
  }
}

/** Compare known fields only so storage metadata cannot mark a draft dirty. */
export function equalSettings(a: UserPreferences, b: UserPreferences) {
  return (Object.keys(a) as (keyof UserPreferences)[]).every((key) => a[key] === b[key]);
}
