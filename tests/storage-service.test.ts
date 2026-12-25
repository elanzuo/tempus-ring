import { it, expect, vi, afterEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { StorageService, webStorage, desktopStorage } from '../src/services/storage-service';
import { defaults } from '../src/services/settings-validation';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const store = new StorageService(webStorage);
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.clearAllMocks();
});

it('imports missing legacy values only and cleans up on commit', async () => {
  localStorage.setItem('tempus-ring-theme', 'nightfall');
  localStorage.setItem('tempus-ring-locale', 'ja');
  localStorage.setItem('tempus_ring_preferences', '{"theme":"dawn-dusk","work_duration":9}');
  const prefs = await store.loadPreferences();
  expect(prefs).toMatchObject({ theme: 'dawn-dusk', language: 'ja', workDuration: 9 });
  expect(localStorage.length).toBe(3);
  await store.savePreferences(prefs);
  expect(localStorage.length).toBe(1);
  expect(await store.loadPreferences()).toEqual(prefs);
  expect(invoke).not.toHaveBeenCalled();
});

it('does not replace corrupted browser data on load', async () => {
  localStorage.setItem('tempus_ring_preferences', '{');
  await expect(store.loadPreferences()).rejects.toMatchObject({ code: 'load' });
  expect(localStorage.getItem('tempus_ring_preferences')).toBe('{');
});

it('does not fall back to a browser copy on desktop failures', async () => {
  const store = new StorageService(desktopStorage);
  localStorage.setItem('tempus_ring_preferences', '{}');
  vi.mocked(invoke).mockRejectedValue(new Error('disk unavailable'));
  await expect(store.loadPreferences()).rejects.toMatchObject({ code: 'load' });
  await expect(store.savePreferences(defaults())).rejects.toMatchObject({ code: 'save' });
  expect(localStorage.getItem('tempus_ring_preferences')).toBe('{}');
});
