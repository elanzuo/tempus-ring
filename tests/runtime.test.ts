import { SettingsPanel } from '../src/components/settings-panel';
import { i18n } from '../src/i18n';
import japanese from '../src/i18n/locales/ja.json';
import { afterEach, expect, it, vi } from 'vitest';
import { createRuntime } from '../src/factories/runtime-factory';
import { defaults } from '../src/services/settings-validation';
import { NotificationService } from '../src/services/notification-service';
import { initialSnapshot } from '../src/services/timer-clock';
import type { SettingsSnapshot } from '../src/types/settings-types';

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));

function mount() {
  const runtime = createRuntime();
  let language = 'en';
  const settings = runtime.createSettings({
    inspect: () => ({
      current: { theme: 'cloudlight', language, dial: true },
      pending: [],
      unapplied: [],
    }),
    apply: vi.fn(),
    fallback: vi.fn(),
    settle: async () => true,
    async preview(field, next) {
      if (field === 'language') language = next.language;
      return true;
    },
    switchTheme: vi.fn(),
    async restore(baseline) {
      language = baseline.language;
    },
    destroy: vi.fn(),
  });
  let state!: SettingsSnapshot;
  settings.subscribe((value) => {
    state = value;
  });
  return { runtime, settings, state: () => state };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('keeps web storage and settles overdue work with the previous policy even if writing fails', async () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const prefs = { ...defaults('en'), workDuration: 1, autoStartBreaks: true, soundEnabled: false };
  localStorage.setItem('tempus_ring_preferences', JSON.stringify(prefs));
  const sent = vi.fn();
  vi.stubGlobal(
    'Notification',
    class extends EventTarget {
      static permission = 'granted';
      constructor(title: string) {
        super();
        sent(title);
      }
      close() {}
    }
  );
  const { runtime, settings, state } = mount();
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  try {
    await runtime.timer.init();
    await settings.initialize();
    await runtime.timer.start();
    settings.beginEdit();
    await settings.updateDraft({ autoStartBreaks: false, notificationsEnabled: false });
    now = 1000;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota');
    });
    await settings.save();
    expect(state().error?.code).toBe('save');
    expect(settings.getSaved()).toEqual(prefs);
    expect(runtime.timer.getState()).toMatchObject({ phase: 'short_break', status: 'running' });
    expect(sent).toHaveBeenCalledOnce();
    await settings.save();
    expect(settings.getSaved().notificationsEnabled).toBe(false);
    expect(sent).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  } finally {
    settings.destroy();
    runtime.destroy();
  }
});

function desktop() {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  const prefs = { ...defaults('en'), workDuration: 60 };
  const stop = vi.fn();
  listen.mockResolvedValue(stop);
  const update = {
    revision: 2,
    control: { periodId: 1, controlVersion: 1 },
    snapshot: { ...initialSnapshot(prefs), status: 'running', remainingTime: 38 },
  };
  invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case 'get_timer_state':
        return update;
      case 'load_preferences':
        return prefs;
      case 'reminder_unavailable':
        return { sound: false, notification: false };
      case 'set_tray_language':
      case 'save_preferences':
        return;
      default:
        throw new Error(command);
    }
  });
  const { runtime, settings, state } = mount();
  vi.unstubAllGlobals();
  function emit(name: string, payload: unknown) {
    const subscription = listen.mock.calls.find(([event]) => event === name);
    if (!subscription) throw new Error(`Missing subscription: ${name}`);
    subscription[1]({ payload });
  }
  return { runtime, settings, state, prefs, stop, emit, update };
}

it('uses a single native commit, keeps tray state and detaches both desktop subscriptions', async () => {
  const { runtime, settings, state, prefs, stop, emit, update } = desktop();
  try {
    await runtime.timer.init();
    await settings.initialize();
    expect(runtime.timer.getState()).toEqual(update.snapshot);
    settings.beginEdit();
    await settings.updateDraft({ workDuration: 120 });
    await settings.save();
    expect(settings.getSaved().workDuration).toBe(120);
    expect(runtime.timer.getState()).toEqual(update.snapshot);
    expect(invoke.mock.calls.map(([name]) => name)).toEqual([
      'get_timer_state',
      'load_preferences',
      'reminder_unavailable',
      'save_preferences',
    ]);
    expect(invoke).toHaveBeenLastCalledWith('save_preferences', {
      preferences: { ...prefs, workDuration: 120 },
    });
    emit('reminder-unavailable', { sound: true, notification: false });
    expect(state().retryable).toContain('notifications');
    await settings.retryApply();
    expect(invoke).toHaveBeenLastCalledWith('reminder_unavailable', { retry: true });
    expect(state().failures).toEqual([]);
    expect(localStorage.length).toBe(0);
  } finally {
    settings.destroy();
    runtime.destroy();
  }
  expect(stop).toHaveBeenCalledTimes(2);
});

it('keeps a native handoff after a failed save without browser fallback or duplicate delivery', async () => {
  const { runtime, settings, state, prefs, emit } = desktop();
  const complete = vi.spyOn(NotificationService.prototype, 'complete');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await runtime.timer.init();
    await settings.initialize();
    settings.beginEdit();
    await settings.updateDraft({ workDuration: 90, notificationsEnabled: false });
    const next = {
      revision: 3,
      control: { periodId: 2, controlVersion: 2 },
      snapshot: {
        ...initialSnapshot(prefs),
        phase: 'short_break',
        duration: 300,
        remainingTime: 300,
        cycle: { target: 4, completed: 1 },
        totalCompleted: 1,
      },
      completion: { id: 1, phase: 'work', duration: 60, totalCompleted: 1 },
    };
    invoke.mockImplementationOnce(async () => {
      emit('timer-update', next);
      throw new Error('disk unavailable');
    });
    await settings.save();
    emit('timer-update', next);
    expect(state().error?.code).toBe('save');
    expect(state().draft?.workDuration).toBe(90);
    expect(settings.getSaved()).toEqual(prefs);
    expect(runtime.timer.getState()).toEqual(next.snapshot);
    expect(complete).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(localStorage.length).toBe(0);
  } finally {
    settings.destroy();
    runtime.destroy();
  }
});

it('translates an existing failure banner without a new settings snapshot', async () => {
  const { runtime, settings } = mount();
  const host = document.createElement('div');
  const launcher=document.createElement('button');
  const container=document.createElement('div');
  const panel=new SettingsPanel({launcher,bannerHost:host, settings,
    host:runtime.createSettingsHost(settings,{container,launcher,themeSwitcher:document.createElement('div')})});
  try {
    expect(container.querySelector('[role=dialog]')).toBeTruthy();
    settings.audioUnavailable(true);
    expect(host.textContent).toBe(i18n.t('settings.feedback.apply'));
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(japanese)));
    await i18n.ensure('ja');
    i18n.activate('ja');
    i18n.announce('en');
    expect(host.textContent).toBe(japanese.settings.feedback.apply);
  } finally {
    panel.destroy();
    settings.destroy();
    runtime.destroy();
    i18n.activate('en');
  }
});

it('syncs effective desktop language on preview and cancel without persisting it', async () => {
  const { runtime, settings } = desktop();
  await settings.initialize();
  const host = runtime.createSettingsHost(settings, {
    container: document.createElement('div'),
    launcher: document.createElement('button'),
    themeSwitcher: document.createElement('div'),
  });
  const languages = () =>
    invoke.mock.calls
      .filter(([command]) => command === 'set_tray_language')
      .map(([, payload]) => payload.language);
  try {
    await vi.waitFor(() => expect(languages()).toEqual(['en']));
    settings.beginEdit();
    await settings.updateDraft({ language: 'ja' });
    await vi.waitFor(() => expect(languages()).toEqual(['en', 'ja']));
    await settings.cancel();
    await vi.waitFor(() => expect(languages()).toEqual(['en', 'ja', 'en']));
    expect(invoke.mock.calls.some(([name]) => name === 'save_preferences')).toBe(false);
  } finally {
    host.destroy();
    settings.destroy();
    runtime.destroy();
  }
});
