import { it, expect } from 'vitest';
import cases from './settings-scenarios.json';
import {
  defaults,
  normalizePreferences,
  systemLanguage,
} from '../src/services/settings-validation';

it.each(cases)('normalizes native and browser fields $input', ({ input, expected }) => {
  const camel = Object.fromEntries(
    Object.entries(expected).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
      value,
    ])
  );
  expect(normalizePreferences(input, 'en')).toEqual({ ...defaults('en'), ...camel });
});
it('detects supported variants without overriding a saved language', () => {
  expect(systemLanguage('zh-Hant-HK')).toBe('zh-TW');
  expect(systemLanguage('ja-JP')).toBe('ja');
  expect(systemLanguage('ZH_TW')).toBe('zh-TW');
  expect(systemLanguage('fr')).toBe('en');
  expect(normalizePreferences({ language: 'en' }, 'zh-CN').language).toBe('en');
});
