import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { expect, it, vi } from 'vitest';
import { defaults } from '../src/services/settings-validation';
import { MainSettingsWindowBridge, SETTINGS_EVENTS } from '../src/services/settings-window-bridge';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(), emitTo: vi.fn() }));

function createBridge() {
  const settings = {
    beginEdit: vi.fn(),
    cancel: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
    updateDraft: vi.fn(),
    retryApply: vi.fn(),
  };
  const bridge = new MainSettingsWindowBridge({
    settings,
    notifications: { getPermission: () => 'unknown', testNotification: vi.fn() },
  });
  return { bridge, settings };
}

it('disconnects the callback retained by Tauri after a rejected tray registration', async () => {
  vi.useFakeTimers();
  const callbacks: Array<() => void> = [];
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    if (event === SETTINGS_EVENTS.OPEN_REQUESTED) {
      callbacks.push(() => handler({ event, id: 1, payload: null }));
      if (callbacks.length === 1) throw new Error('IPC offline');
    }
    return () => {};
  });
  const { bridge, settings } = createBridge();
  try {
    await vi.runAllTimersAsync();
    expect(callbacks).toHaveLength(2);
    callbacks[0]!();
    expect(settings.beginEdit).not.toHaveBeenCalled();
    callbacks[1]!();
    expect(settings.beginEdit).toHaveBeenCalledOnce();
  } finally {
    bridge.destroy();
    vi.mocked(listen).mockReset();
    vi.useRealTimers();
  }
});

it.each(['throw', 'reject'])('delivers actions once after a failed unlisten (%s)', async (mode) => {
  const actions: Array<() => void> = [];
  const failure = new Error('Unable to unregister listener');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let first = true;
  vi.mocked(listen).mockImplementation(async (event, handler) => {
    if (event === SETTINGS_EVENTS.READY && first) {
      first = false;
      throw new Error('IPC offline');
    }
    if (event === SETTINGS_EVENTS.ACTION) {
      const payload = { id: 1, action: { type: 'change', patch: { volume: 0.3 } } };
      actions.push(() => handler({ event, id: 7, payload }));
      if (actions.length === 1)
        return () => {
          if (mode === 'throw') throw failure;
          return Promise.reject(failure);
        };
    }
    return () => {};
  });
  const { bridge, settings } = createBridge();
  try {
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith('Failed to detach settings window listener', failure)
    );
    const saved = defaults('en');
    bridge.render({
      status: 'editing',
      saved,
      draft: saved,
      dirty: false,
      error: null,
      appearance: { theme: saved.theme, language: saved.language, dial: true },
      previewing: false,
      failures: [],
      retryable: [],
      retrying: [],
      busy: false,
      canDiscard: false,
    });
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'open_settings_window',
        expect.objectContaining({ id: 1 })
      )
    );
    expect(actions).toHaveLength(2);
    actions[0]!();
    expect(settings.updateDraft).not.toHaveBeenCalled();
    actions[1]!();
    expect(settings.updateDraft).toHaveBeenCalledExactlyOnceWith({ volume: 0.3 });
  } finally {
    bridge.destroy();
    vi.mocked(listen).mockReset();
    vi.mocked(invoke).mockReset();
    log.mockRestore();
  }
});
