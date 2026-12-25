import { AppearanceCoordinator } from '../src/factories/appearance-coordinator';
import { ThemeManager } from '../src/services/theme-manager';
import type { ThemeName } from '../src/types/theme-types';
import { expect, it, vi } from 'vitest';
import { SettingsService } from '../src/services/settings-service';
import { defaults } from '../src/services/settings-validation';
import type { SettingsSnapshot } from '../src/types/settings-types';

function deferred() {
  let finish!: () => void;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

async function setup() {
  const activate = vi.fn((_theme: ThemeName) => {});
  const dispose = vi.fn();
  const deps = {
    load: vi.fn(async () => defaults('en')),
    prepare: vi.fn(async (_name: ThemeName) => {}),
    translate: vi.fn((_language: string) => true),
    activate,
    dispose,
    persist: vi.fn(async () => {}),
    apply: vi.fn(async () => {}),
  };
  let theme: ThemeName = 'cloudlight';
  let language = 'en';
  let available = false;
  const themes = new ThemeManager();
  const appearance = new AppearanceCoordinator(
    {
      prepare: deps.prepare,
      getCurrentThemeName: () => theme,
      getThemeDefinition: (name) => themes.getThemeDefinition(name),
      activate: (name) => {
        activate(name);
        theme = name;
      },
      announce: vi.fn(),
    },
    {
      get available() {
        return available;
      },
      showDigital() {
        available = false;
      },
      async prepare(_theme, signal) {
        signal.addEventListener('abort', dispose, { once: true });
        return (commit) => {
          commit();
          available = true;
        };
      },
    },
    {
      getCurrentLocale: () => language,
      async ensure(value) {
        if (!deps.translate(value)) throw new Error('language unavailable');
      },
      activate(value) {
        language = value;
      },
      announce: vi.fn(),
    }
  );
  const notifications = vi.fn();
  const service = new SettingsService({
    load: deps.load,
    persist: deps.persist,
    appearance,
    timer: deps.apply,
    notifications,
  });
  await service.initialize();
  let state!: SettingsSnapshot;
  service.subscribe((snapshot) => {
    state = snapshot;
  });
  vi.clearAllMocks();
  return {
    service,
    deps,
    notifications,
    loseDial: () => {
      available = false;
    },
    state: () => state,
  };
}

it('keeps a readonly draft separate and cancels without applying timer changes', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  await service.updateDraft({ theme: 'nightfall', language: 'ja', workDuration: 2400 });
  expect(Object.isFrozen(state().draft)).toBe(true);
  expect(service.getSaved()).toEqual(defaults('en'));
  expect(state().dirty).toBe(true);
  await service.cancel();
  expect(deps.activate).toHaveBeenLastCalledWith('cloudlight');
  expect(deps.translate).toHaveBeenLastCalledWith('en');
  service.beginEdit();
  await service.save();
  expect(deps.apply).not.toHaveBeenCalled();
  expect(deps.persist).not.toHaveBeenCalled();
});

it('ignores late resources after cancellation and reopening', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  const late = deferred();
  deps.prepare.mockReturnValueOnce(late.promise);
  const old = service.updateDraft({ theme: 'nightfall' });
  await Promise.resolve();
  const closing = service.cancel();
  service.beginEdit();
  await closing;
  await service.updateDraft({ theme: 'dawn-dusk' });
  late.finish();
  await old;
  expect(deps.activate).not.toHaveBeenCalledWith('nightfall');
  expect(state().draft?.theme).toBe('dawn-dusk');
  expect(deps.persist).not.toHaveBeenCalled();
});

it('coalesces queued themes and waits for the final selection before saving once', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  const late = deferred();
  deps.prepare.mockReturnValueOnce(late.promise);
  const first = service.updateDraft({ theme: 'nightfall' });
  const last = service.updateDraft({ theme: 'dawn-dusk' });
  const saving = service.save();
  await Promise.all([service.save(), service.cancel(), service.updateDraft({ language: 'ja' })]);
  expect(state().status).toBe('saving');
  expect(deps.persist).not.toHaveBeenCalled();
  late.finish();
  await Promise.all([first, last, saving]);
  expect(deps.prepare).not.toHaveBeenCalledWith('nightfall');
  expect(deps.persist).toHaveBeenCalledExactlyOnceWith({ ...defaults('en'), theme: 'dawn-dusk' });
  expect(state().status).toBe('closed');
});

it('restores the last successful preview and retains unrelated fields on resource failure', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  await service.updateDraft({ theme: 'nightfall' });
  deps.prepare.mockRejectedValueOnce(new Error('missing CSS'));
  const request = service.updateDraft({ theme: 'dawn-dusk', soundEnabled: false });
  await service.save();
  await request;
  expect(state()).toMatchObject({
    status: 'editing',
    draft: { theme: 'nightfall', soundEnabled: false },
    error: { code: 'preview' },
  });
  expect(deps.persist).not.toHaveBeenCalled();
  await service.cancel();
  expect(deps.activate).toHaveBeenLastCalledWith('cloudlight');
});

it('rejects invalid values and retries a failed write before applying changes', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  await service.updateDraft({ workDuration: 0 });
  await service.save();
  expect(state().error?.code).toBe('invalid');
  expect(deps.persist).not.toHaveBeenCalled();
  await service.updateDraft({ workDuration: 2400 });
  deps.persist.mockRejectedValueOnce(new Error('full'));
  await service.save();
  expect(state()).toMatchObject({
    status: 'editing',
    saved: { workDuration: 1500 },
    draft: { workDuration: 2400 },
  });
  expect(deps.apply).not.toHaveBeenCalled();
  await service.save();
  expect(deps.apply).toHaveBeenCalledExactlyOnceWith({ ...defaults('en'), workDuration: 2400 });
});

it('retries runtime synchronization without rewriting committed preferences', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  await service.updateDraft({ autoStartBreaks: true });
  deps.apply.mockRejectedValueOnce(new Error('timer unavailable'));
  await service.save();
  expect(state()).toMatchObject({
    status: 'closed',
    failures: ['timer'],
    saved: { autoStartBreaks: true },
    draft: null,
  });
  await service.retryApply();
  expect(state().status).toBe('closed');
  expect(deps.persist).toHaveBeenCalledTimes(1);
  expect(deps.apply).toHaveBeenCalledTimes(2);
});

it('leaves the old quick theme intact after a failed write', async () => {
  const { service, deps, state } = await setup();
  deps.persist.mockRejectedValueOnce(new Error('disk'));
  await service.switchTheme('nightfall');
  expect(deps.activate).not.toHaveBeenCalled();
  expect(deps.dispose).toHaveBeenCalledOnce();
  expect(state()).toMatchObject({
    status: 'closed',
    error: { code: 'save' },
    saved: { theme: 'cloudlight' },
  });
  await service.switchTheme('nightfall');
  expect(service.getSaved().theme).toBe('nightfall');
  expect(deps.apply).not.toHaveBeenCalled();
});

it('reports unreadable preferences without overwriting them on startup', async () => {
  const { service, deps, state } = await setup();
  deps.load.mockRejectedValueOnce(new Error('broken data'));
  await service.initialize();
  expect(state()).toMatchObject({ status: 'closed', error: { code: 'load' } });
  expect(deps.persist).not.toHaveBeenCalled();
});

it('keeps a failed language choice out of the draft', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  deps.translate.mockReturnValueOnce(false);
  await service.updateDraft({ language: 'ja', soundEnabled: false });
  expect(state()).toMatchObject({
    draft: { language: 'en', soundEnabled: false },
    error: { code: 'preview' },
  });
  expect(deps.persist).not.toHaveBeenCalled();
});

it('cancels an already loading preview without waiting for its network response', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  const late = deferred();
  deps.prepare.mockReturnValueOnce(late.promise);
  const request = service.updateDraft({ theme: 'nightfall' });
  await Promise.resolve();
  await service.cancel();
  expect(state().status).toBe('closed');
  late.finish();
  await request;
  expect(deps.activate).not.toHaveBeenCalledWith('nightfall');
});

it('keeps the saved appearance when fallback is required and retries without writing', async () => {
  const { service, deps, state, loseDial } = await setup();
  loseDial();
  deps.load.mockResolvedValueOnce({ ...defaults('en'), theme: 'nightfall' });
  deps.prepare.mockRejectedValueOnce(new Error('bad dial'));
  await service.initialize();
  expect(state()).toMatchObject({
    status: 'closed',
    failures: ['theme'],
    saved: { theme: 'nightfall' },
  });
  expect(deps.activate).toHaveBeenLastCalledWith('cloudlight');
  await service.retryApply();
  expect(deps.activate).toHaveBeenLastCalledWith('nightfall');
  expect(deps.persist).not.toHaveBeenCalled();
});

it('never repeats a successful quick write after a failed commit', async () => {
  const { service, deps, state } = await setup();
  deps.activate.mockImplementationOnce(() => {
    throw new Error('commit');
  });
  await service.switchTheme('nightfall');
  expect(state()).toMatchObject({
    status: 'closed',
    failures: ['theme'],
    saved: { theme: 'nightfall' },
  });
  await service.retryApply();
  expect(deps.persist).toHaveBeenCalledOnce();
  expect(state().status).toBe('closed');
});

it('recovers a failed edited theme before persisting the intact draft', async () => {
  const { service, deps, state, loseDial } = await setup();
  service.beginEdit();
  await service.updateDraft({ workDuration: 2400 });
  await service.updateDraft({ theme: 'nightfall' });
  loseDial();
  await service.dialFailed(new Error('lost dial'));
  deps.prepare.mockRejectedValueOnce(new Error('not ready'));
  await service.save();
  expect(state()).toMatchObject({ status: 'editing', draft: { workDuration: 2400 } });
  expect(deps.persist).not.toHaveBeenCalled();
  await service.save();
  expect(deps.activate).toHaveBeenLastCalledWith('nightfall');
  expect(deps.persist).toHaveBeenCalledOnce();
});

it('keeps the preview language when cancellation cannot restore the dial, then saves it', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  await service.updateDraft({ theme: 'nightfall', language: 'ja' });
  deps.prepare.mockRejectedValueOnce(new Error('restore failed'));
  await service.cancel();
  expect(state().error?.code).toBe('restore');
  expect(state().appearance.language).toBe('ja');
  await service.save();
  expect(service.getSaved().language).toBe('ja');
  expect(state().appearance.language).toBe('ja');
});

it('saves timing edits during fallback without silently saving Cloudlight', async () => {
  const { service, deps, state } = await setup();
  deps.load.mockResolvedValueOnce({ ...defaults('en'), theme: 'nightfall' });
  deps.prepare.mockRejectedValueOnce(new Error('offline'));
  await service.initialize();
  service.beginEdit();
  expect(state().draft?.theme).toBe('nightfall');
  await service.updateDraft({ workDuration: 2100 });
  await service.save();
  expect(deps.persist).toHaveBeenCalledExactlyOnceWith({
    ...defaults('en'),
    theme: 'nightfall',
    workDuration: 2100,
  });
});

it('does not replace a conflicting preview on retry', async () => {
  const { service, deps, state } = await setup();
  deps.load.mockResolvedValueOnce({ ...defaults('en'), theme: 'nightfall' });
  deps.prepare.mockRejectedValueOnce(new Error('offline'));
  await service.initialize();
  service.beginEdit();
  await service.updateDraft({ theme: 'dawn-dusk' });
  await service.retryApply();
  expect(state().draft?.theme).toBe('dawn-dusk');
  expect(deps.activate).toHaveBeenLastCalledWith('dawn-dusk');
});

it('continues applying appearance after timer and reminder errors and retries independently', async () => {
  const { service, deps, state, notifications } = await setup();
  deps.load.mockResolvedValueOnce({ ...defaults('ja'), theme: 'nightfall', soundEnabled: false });
  deps.apply.mockRejectedValueOnce(new Error('timer offline'));
  notifications.mockImplementationOnce(() => {
    throw new Error('reminders offline');
  });
  await service.initialize();
  expect(state().appearance).toEqual({ language: 'ja', theme: 'nightfall', dial: true });
  expect(new Set(state().failures)).toEqual(new Set(['notifications', 'timer']));
  service.beginEdit();
  await service.updateDraft({ workDuration: 2100 });
  expect(state().retryable).toEqual(['notifications']);
  await service.retryApply();
  expect(state().failures).toEqual(['timer']);
  expect(deps.apply).toHaveBeenCalledOnce();
  expect(notifications).toHaveBeenCalledTimes(2);
  expect(deps.activate).toHaveBeenCalledOnce();
  expect(deps.persist).not.toHaveBeenCalled();
  expect(state().draft?.workDuration).toBe(2100);
});

it('advances only recovered baseline fields and merges repeat retry clicks', async () => {
  const { service, deps, state } = await setup();
  deps.load.mockResolvedValueOnce({ ...defaults('en'), theme: 'nightfall' });
  deps.prepare.mockRejectedValueOnce(new Error('offline'));
  await service.initialize();
  service.beginEdit();
  await service.updateDraft({ language: 'ja' });
  const late = deferred();
  deps.prepare.mockReturnValueOnce(late.promise);
  const recovery = service.retryApply();
  await service.retryApply();
  await service.updateDraft({ workDuration: 1800 });
  late.finish();
  await recovery;
  expect(state().draft).toMatchObject({ language: 'ja', workDuration: 1800 });
  expect(state().failures).toEqual([]);
  await service.cancel();
  expect(state().appearance).toEqual({ language: 'en', theme: 'nightfall', dial: true });
  expect(deps.prepare).toHaveBeenCalledTimes(2);
  expect(deps.persist).not.toHaveBeenCalled();
});

it('rolls back a staged locale on activation error and offers discard after repeated failure', async () => {
  const { service, deps, state } = await setup();
  service.beginEdit();
  await service.updateDraft({ theme: 'nightfall', language: 'ja', workDuration: 2400 });
  deps.activate.mockImplementation(() => {
    throw new Error('broken theme');
  });
  await service.cancel();
  expect(state().appearance).toEqual({ language: 'ja', theme: 'nightfall', dial: true });
  expect(state().canDiscard).toBe(true);
  await service.discard();
  expect(state()).toMatchObject({
    status: 'closed',
    draft: null,
    appearance: { dial: false, language: 'en' },
    failures: ['theme'],
  });
  expect(service.getSaved()).toEqual(defaults('en'));
  expect(deps.persist).not.toHaveBeenCalled();
});

it('keeps language previews independent from a delayed failing theme', async () => {
  const { service, deps, state } = await setup();
  const late = deferred();
  deps.prepare.mockImplementationOnce(async () => {
    await late.promise;
    throw new Error('theme missing');
  });
  service.beginEdit();
  const theme = service.updateDraft({ theme: 'nightfall' });
  await service.updateDraft({ language: 'ja' });
  await service.updateDraft({ language: 'zh-TW' });
  expect(state().appearance.language).toBe('zh-TW');
  late.finish();
  await theme;
  expect(state().draft).toMatchObject({ theme: 'cloudlight', language: 'zh-TW' });
  expect(state().appearance.language).toBe('zh-TW');
  await service.save();
  expect(service.getSaved().language).toBe('zh-TW');
  expect(deps.prepare).toHaveBeenCalledOnce();
});

it('does not write or commit a queued save after teardown', async () => {
  const { service, deps } = await setup();
  const late = deferred();
  deps.prepare.mockReturnValueOnce(late.promise);
  service.beginEdit();
  const request = service.updateDraft({ theme: 'nightfall' });
  await Promise.resolve();
  const saving = service.save();
  service.destroy();
  late.finish();
  await Promise.all([request, saving]);
  expect(deps.persist).not.toHaveBeenCalled();
  expect(deps.activate).not.toHaveBeenCalled();
});

it('falls back after a pending theme also fails when the active dial is lost', async () => {
  const { service, deps, state, loseDial } = await setup();
  await service.switchTheme('nightfall');
  service.beginEdit();
  const late = deferred();
  deps.prepare.mockImplementationOnce(async () => {
    await late.promise;
    throw new Error('unavailable');
  });
  const preview = service.updateDraft({ theme: 'dawn-dusk', workDuration: 2700 });
  await Promise.resolve();
  loseDial();
  const recovery = service.dialFailed(new Error('active dial lost'));
  late.finish();
  await Promise.all([preview, recovery]);
  expect(state().appearance).toMatchObject({ theme: 'cloudlight', dial: true });
  expect(state().draft).toMatchObject({ theme: 'nightfall', workDuration: 2700 });
  expect(state().failures).toContain('theme');
  expect(deps.persist).toHaveBeenCalledOnce();
});

it('keeps unreadable preferences silent until a valid save', async () => {
  const { service, deps, notifications } = await setup();
  deps.load.mockRejectedValueOnce(new Error('damaged preferences'));
  await service.initialize();
  expect(notifications.mock.calls[0]?.[0]).toMatchObject({
    notificationsEnabled: false,
    soundEnabled: false,
  });
  service.beginEdit();
  await service.updateDraft({ workDuration: 1200 });
  await service.save();
  expect(notifications.mock.calls.at(-1)?.[0]).toMatchObject({
    notificationsEnabled: true,
    soundEnabled: true,
  });
});

it('reports quick preparation failure before writing and cancels activation on teardown', async () => {
  const { service, deps, state } = await setup();
  deps.prepare.mockRejectedValueOnce(new Error('stylesheet'));
  await service.switchTheme('nightfall');
  expect(state().error?.code).toBe('preview');
  expect(deps.persist).not.toHaveBeenCalled();
  const write = deferred();
  deps.persist.mockReturnValueOnce(write.promise);
  const switching = service.switchTheme('nightfall');
  await vi.waitFor(() => expect(deps.persist).toHaveBeenCalledOnce());
  expect(state().appearance.theme).toBe('cloudlight');
  service.destroy();
  expect(deps.dispose).toHaveBeenCalledOnce();
  write.finish();
  await switching;
  expect(deps.activate).not.toHaveBeenCalled();
});
