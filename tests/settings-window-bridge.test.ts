import { describe, expect, it, vi } from 'vitest';
import {
  createSettingsWindowClient,
  deserializeSettingsSnapshot,
  MAIN_WINDOW_LABEL,
  MainSettingsWindowBridge,
  SETTINGS_EVENTS,
  type SettingsWindowStatePayload,
  serializeSettingsSnapshot,
  type WindowBridgeTransport,
} from '../src/services/settings-window-bridge';
import { defaults } from '../src/services/settings-validation';
import type { ReminderControls } from '../src/types/reminder-types';
import { SettingsError, type SettingsSnapshot } from '../src/types/settings-types';

function createSnapshot(patch: Partial<SettingsSnapshot> = {}): SettingsSnapshot {
  const saved = defaults('en');
  return Object.freeze({
    status: 'editing',
    saved,
    draft: saved,
    dirty: false,
    appearance: { theme: saved.theme, language: saved.language, dial: true },
    previewing: false,
    failures: [],
    retryable: [],
    retrying: [],
    busy: false,
    error: null,
    canDiscard: false,
    ...patch,
  });
}

function createMemoryBus() {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const emitted: Array<{ target: string; event: string; payload: unknown }> = [];
  const openWindow = vi.fn(async () => {});
  const closeWindow = vi.fn(async () => {});

  const transport: WindowBridgeTransport = {
    setTrayLanguage: vi.fn(async () => {}),
    openWindow,
    closeWindow,
    async emitTo(target, event, payload) {
      emitted.push({ target, event, payload });
      const listeners = handlers.get(event);
      if (!listeners) return;
      for (const listener of [...listeners]) listener(payload);
    },
    async listen(event, handler) {
      let listeners = handlers.get(event);
      if (!listeners) {
        listeners = new Set();
        handlers.set(event, listeners);
      }
      const wrapped = (payload: unknown) => handler(payload as never);
      listeners.add(wrapped);
      return () => {
        listeners?.delete(wrapped);
      };
    },
  };

  return { transport, emitted, openWindow, closeWindow };
}

describe('settings-window-bridge', () => {
  it('round-trips SettingsSnapshot including SettingsError codes', () => {
    const original = createSnapshot({
      dirty: true,
      failures: ['timer', 'theme'],
      retryable: ['timer'],
      retrying: ['notifications'],
      canDiscard: true,
      error: new SettingsError('restore', 'boom'),
    });

    const restored = deserializeSettingsSnapshot(serializeSettingsSnapshot(original));
    expect(restored.status).toBe('editing');
    expect(restored.dirty).toBe(true);
    expect(restored.failures).toEqual(['timer', 'theme']);
    expect(restored.retryable).toEqual(['timer']);
    expect(restored.retrying).toEqual(['notifications']);
    expect(restored.canDiscard).toBe(true);
    expect(restored.error).toBeInstanceOf(SettingsError);
    expect(restored.error?.code).toBe('restore');
  });

  it('syncs state on ready and forwards remote actions to SettingsService', async () => {
    const bus = createMemoryBus();
    const settings = {
      beginEdit: vi.fn(),
      updateDraft: vi.fn(async () => {}),
      save: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
      retryApply: vi.fn(async () => {}),
      discard: vi.fn(async () => {}),
    };
    let permission: ReturnType<ReminderControls['getPermission']> = 'default';
    const notifications: ReminderControls = {
      getPermission: () => permission,
      testNotification: vi.fn(async () => {}),
      requestPermission: vi.fn(async () => {
        permission = 'granted';
        return 'granted' as const;
      }),
    };

    const bridge = new MainSettingsWindowBridge({
      settings,
      notifications,
      transport: bus.transport,
    });
    const client = createSettingsWindowClient(1, bus.transport);
    const received: SettingsWindowStatePayload[] = [];
    const unlisten = await client.onState((payload) => received.push(payload));

    const snapshot = createSnapshot();
    bridge.render(snapshot);
    await vi.waitFor(() => expect(received.length).toBeGreaterThan(0));
    await client.sendReady();

    expect(received.length).toBeGreaterThanOrEqual(1);
    expect(received[received.length - 1]?.permission).toBe('default');
    expect(received.at(-1)?.sequence).toBeGreaterThan(0);

    await client.sendAction({ type: 'change', patch: { theme: 'nightfall' } });
    await client.sendAction({ type: 'save' });
    await client.sendAction({ type: 'retry' });
    await client.sendAction({ type: 'discard' });
    await client.sendAction({ type: 'cancel' });
    await client.sendAction({ type: 'testNotification' });
    await client.sendAction({ type: 'requestPermission' });

    expect(settings.updateDraft).toHaveBeenCalledWith({ theme: 'nightfall' });
    expect(settings.save).toHaveBeenCalledTimes(1);
    expect(settings.retryApply).toHaveBeenCalledTimes(1);
    expect(settings.discard).toHaveBeenCalledTimes(1);
    expect(settings.cancel).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(notifications.testNotification).toHaveBeenCalledTimes(2));
    expect(notifications.requestPermission).toHaveBeenCalledTimes(1);
    expect(received[received.length - 1]?.permission).toBe('granted');

    unlisten();
    bridge.destroy();
  });

  it('handles native window destruction and tray open requests safely', async () => {
    const bus = createMemoryBus();
    const settings = {
      beginEdit: vi.fn(),
      updateDraft: vi.fn(async () => {}),
      save: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
      retryApply: vi.fn(async () => {}),
      discard: vi.fn(async () => {}),
    };
    const notifications: ReminderControls = {
      getPermission: () => 'unknown',
      testNotification: vi.fn(async () => {}),
    };

    const bridge = new MainSettingsWindowBridge({
      settings,
      notifications,
      transport: bus.transport,
    });
    await Promise.resolve();

    await bus.transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.OPEN_REQUESTED, null);
    expect(settings.beginEdit).toHaveBeenCalledTimes(1);

    // Clicking tray Settings again while editing focuses the existing window
    bridge.render(createSnapshot({ busy: false, status: 'editing' }));
    await vi.waitFor(() => expect(bus.openWindow).toHaveBeenCalledOnce());
    await bus.transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.OPEN_REQUESTED, null);
    await vi.waitFor(() => expect(bus.openWindow).toHaveBeenCalledTimes(2));

    // Busy edits ignore native destroyed notifications until settled
    bridge.render(createSnapshot({ busy: true, status: 'saving' }));
    await bus.transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.WINDOW_CLOSED, 1);
    expect(settings.cancel).not.toHaveBeenCalled();

    await bus.transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.OPEN_REQUESTED, null);
    await vi.waitFor(() => expect(bus.openWindow).toHaveBeenCalledTimes(3));
    expect(settings.beginEdit).toHaveBeenCalledTimes(1);

    // Closing the native window while editing rolls back unsaved previews via cancel()
    bridge.render(createSnapshot({ busy: false, status: 'editing' }));
    await bus.transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.WINDOW_CLOSED, 2);
    expect(settings.cancel).toHaveBeenCalledTimes(1);

    // Already closed state (e.g. after Save) does not trigger another cancel
    bridge.render(createSnapshot({ status: 'closed', draft: null }));
    await bus.transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.WINDOW_CLOSED, 2);
    expect(settings.cancel).toHaveBeenCalledTimes(1);
    expect(
      bus.emitted.some(
        (entry) => entry.target === 'settings-1' && entry.event === SETTINGS_EVENTS.STATE
      )
    ).toBe(true);

    bridge.destroy();
  });

  it('orders a close behind a pending native open', async () => {
    const bus = createMemoryBus();
    let finish!: () => void;
    bus.openWindow.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const bridge = new MainSettingsWindowBridge({
      settings: {
        beginEdit: vi.fn(),
        updateDraft: vi.fn(),
        save: vi.fn(),
        cancel: vi.fn(),
        retryApply: vi.fn(),
        discard: vi.fn(),
      },
      notifications: { getPermission: () => 'unknown', testNotification: vi.fn() },
      transport: bus.transport,
    });
    bridge.render(createSnapshot());
    await vi.waitFor(() => expect(bus.openWindow).toHaveBeenCalledOnce());
    bridge.render(createSnapshot({ status: 'closed', draft: null }));
    expect(bus.closeWindow).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(bus.closeWindow).toHaveBeenCalledOnce());
    bridge.destroy();
  });

  it('restores tray language after an in-flight preview and ignores stale drafts', async () => {
    const bus = createMemoryBus();
    let finish!: () => void;
    const apply = vi.fn(async (_language: string) => {});
    apply.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    bus.transport.setTrayLanguage = apply;
    const bridge = new MainSettingsWindowBridge({
      settings: {
        beginEdit: vi.fn(),
        updateDraft: vi.fn(),
        save: vi.fn(),
        cancel: vi.fn(),
        retryApply: vi.fn(),
        discard: vi.fn(),
      },
      notifications: { getPermission: () => 'unknown', testNotification: vi.fn() },
      transport: bus.transport,
    });

    const snapshot = createSnapshot();
    bridge.render({ ...snapshot, appearance: { ...snapshot.appearance, language: 'ja' } });
    await vi.waitFor(() => expect(apply).toHaveBeenCalledWith('ja'));
    bridge.render({ ...snapshot, appearance: { ...snapshot.appearance, language: 'zh-TW' } });
    bridge.render(createSnapshot({ status: 'closed', draft: null }));
    bridge.render(createSnapshot({ status: 'closed', draft: null }));
    expect(apply).toHaveBeenCalledOnce();
    finish();
    await vi.waitFor(() => expect(apply.mock.calls).toEqual([['ja'], ['en']]));
    bridge.destroy();
  });
});

function nativeSession() {
  const bus = createMemoryBus();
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
    transport: bus.transport,
    notifications: { getPermission: () => 'unknown', testNotification: vi.fn() },
  });
  const destroyed = (id = 1) =>
    bus.transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.WINDOW_CLOSED, id);
  const render = (patch: Partial<SettingsSnapshot> = {}) => bridge.render(createSnapshot(patch));
  return { ...bus, settings, bridge, destroyed, render };
}

it('isolates a rapid reopen from old inputs, actions and delayed destruction', async () => {
  const s = nativeSession();
  const saved = defaults('en');
  s.render({ draft: { ...saved, workDuration: 2400 } });
  await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledOnce());
  s.render({ status: 'restoring', busy: true });
  s.render({ status: 'closed', draft: null });
  s.render();
  await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledTimes(2));
  expect(s.closeWindow).toHaveBeenCalledWith(1);
  expect(s.openWindow).toHaveBeenLastCalledWith(2, saved.theme, 'en', false);
  const state = s.emitted.find((entry) => entry.target === 'settings-2')
    ?.payload as SettingsWindowStatePayload;
  expect(state.snapshot.draft).toEqual(saved);
  await s.destroyed();
  await createSettingsWindowClient(1, s.transport).sendAction({ type: 'cancel' });
  expect(s.settings.cancel).not.toHaveBeenCalled();
  await s.destroyed(2);
  expect(s.settings.cancel).toHaveBeenCalledOnce();
});

for (const patch of [{ busy: true, status: 'saving' as const }, { retrying: ['timer' as const] }]) {
  it('defers native close until editing resumes after ' + JSON.stringify(patch), async () => {
    const s = nativeSession();
    s.render();
    await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledOnce());
    s.render(patch);
    await s.destroyed();
    expect(s.settings.cancel).not.toHaveBeenCalled();
    s.render();
    s.render();
    expect(s.settings.cancel).toHaveBeenCalledOnce();
  });
}

it('clears deferred close after a successful save', async () => {
  const s = nativeSession();
  s.render({ busy: true, status: 'saving' });
  await s.destroyed();
  s.render({ status: 'closed', draft: null });
  s.render();
  expect(s.settings.cancel).not.toHaveBeenCalled();
});

it('rolls back if creation fails and restores recovery controls if rollback fails', async () => {
  const s = nativeSession();
  s.openWindow.mockRejectedValueOnce(new Error('unavailable'));
  s.render();
  await vi.waitFor(() => expect(s.settings.cancel).toHaveBeenCalledOnce());
  s.render({ busy: true, status: 'restoring' });
  s.render({ canDiscard: true, error: new SettingsError('restore') });
  await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledTimes(2));
  expect(s.settings.discard).not.toHaveBeenCalled();
});

it('exits without saving when even the recovery window cannot open', async () => {
  const s = nativeSession();
  s.openWindow.mockRejectedValue(new Error('unavailable'));
  s.render();
  await vi.waitFor(() => expect(s.settings.cancel).toHaveBeenCalledOnce());
  s.render({ status: 'restoring', busy: true });
  s.render({ canDiscard: true, error: new SettingsError('restore') });
  await vi.waitFor(() => expect(s.settings.discard).toHaveBeenCalledOnce());
  expect(s.settings.save).not.toHaveBeenCalled();
  expect(s.openWindow).toHaveBeenCalledTimes(2);
});

it('keeps the draft when only focusing an existing window fails', async () => {
  const s = nativeSession();
  s.render();
  await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledOnce());
  s.openWindow.mockRejectedValueOnce(new Error('focus denied'));
  s.bridge.requestOpen();
  await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledTimes(2));
  expect(s.settings.cancel).not.toHaveBeenCalled();
  await s.destroyed();
  expect(s.settings.cancel).toHaveBeenCalledOnce();
});

it.each(['retry', 'save'] as const)(
  'honors a pending native close after %s in the recovery window',
  async (operation) => {
    const s = nativeSession();
    const recovery = { canDiscard: true, error: new SettingsError('restore') };
    s.render(recovery);
    await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledOnce());

    const pending: Partial<SettingsSnapshot> =
      operation === 'retry'
        ? { ...recovery, retrying: ['notifications'] }
        : { canDiscard: true, status: 'saving', busy: true };
    s.render(pending);
    await s.destroyed();
    s.render(pending);
    expect(s.settings.cancel).not.toHaveBeenCalled();

    s.render(
      operation === 'retry' ? recovery : { canDiscard: true, error: new SettingsError('save') }
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(s.openWindow).toHaveBeenCalledOnce();
    expect(s.settings.cancel).toHaveBeenCalledOnce();
    s.render({ ...recovery, status: 'restoring', busy: true });
    if (operation === 'retry') {
      s.render({ status: 'closed', draft: null });
      await Promise.resolve();
      expect(s.openWindow).toHaveBeenCalledOnce();
    } else {
      s.render(recovery);
      await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledTimes(2));
    }
    expect(s.settings.cancel).toHaveBeenCalledOnce();
  }
);

it('reopens recovery without a second cancel if the window closes during restoration', async () => {
  const s = nativeSession();
  s.render();
  await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledOnce());
  s.render({ status: 'restoring', busy: true });
  await s.destroyed();
  s.render({ canDiscard: true, error: new SettingsError('restore') });
  await vi.waitFor(() => expect(s.openWindow).toHaveBeenCalledTimes(2));
  expect(s.settings.cancel).not.toHaveBeenCalled();
});
