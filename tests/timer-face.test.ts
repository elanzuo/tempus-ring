import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TimerFace } from '../src/components/timer-face';
import { AppearanceCoordinator } from '../src/factories/appearance-coordinator';
import { SettingsService } from '../src/services/settings-service';
import { defaults } from '../src/services/settings-validation';
import { ThemeManager } from '../src/services/theme-manager';
import { TimerPhase, type ThemeName } from '../src/types';

const frame = {
  progress: 0.25,
  timeText: '18:45',
  phase: TimerPhase.WORK,
  status: 'running' as const,
};
const host = document.createElement('div');
const create = vi.fn(() => ({ render: vi.fn(), destroy: vi.fn() }));
const failure = vi.fn();
const themes = new ThemeManager();
let face: TimerFace;
let appearance: AppearanceCoordinator;
let hidden = false;
let width = 260;
const observed = new Set<Element>();
let resize: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.append(host);
  hidden = false;
  width = 260;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width, height: 260 }) as DOMRect
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private nodes = new Set<Element>();
      constructor(private callback: () => void) {}
      observe(node: Element) {
        resize = this.callback;
        observed.add(node);
        this.nodes.add(node);
      }
      unobserve(node: Element) {
        observed.delete(node);
        this.nodes.delete(node);
      }
      disconnect() {
        for (const node of this.nodes) this.unobserve(node);
      }
    }
  );
  vi.spyOn(themes, 'prepare').mockResolvedValue();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  face = new TimerFace(host, create, failure);
  face.render(frame);
  appearance = new AppearanceCoordinator(themes, face);
});
afterEach(() => {
  appearance.destroy();
  face.destroy();
  expect(observed.size).toBe(0);
  expect(document.querySelector('.timer-face-preview')).toBeNull();
  host.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function applyTheme(theme: ThemeName) {
  return appearance.apply('theme', { theme, language: 'en' });
}

function pendingSave() {
  let finish!: () => void;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { save: vi.fn(() => promise), finish };
}

it('commits only the latest choice with the current frame and releases each instance once', async () => {
  await applyTheme('cloudlight');
  const first = create.mock.results[0]!.value;
  const initial = pendingSave();
  const replacement = pendingSave();
  const old = appearance.switchTheme('nightfall', initial.save);
  await vi.advanceTimersByTimeAsync(0);
  expect(initial.save).toHaveBeenCalledOnce();
  const stale = create.mock.results[1]!.value;
  const latest = appearance.switchTheme('dawn-dusk', replacement.save);
  await vi.advanceTimersByTimeAsync(0);
  expect(replacement.save).toHaveBeenCalledOnce();
  expect(stale.destroy).toHaveBeenCalledOnce();
  initial.finish();
  await expect(old).rejects.toThrow();
  expect(first.destroy).not.toHaveBeenCalled();
  const next = { ...frame, progress: 0.6 };
  face.render(next);
  replacement.finish();
  await latest;
  expect(stale.destroy).toHaveBeenCalledOnce();
  expect(first.destroy).toHaveBeenCalledOnce();
  const active = create.mock.results[2]!.value;
  expect(active.render).toHaveBeenLastCalledWith(next);
  expect(active.destroy).not.toHaveBeenCalled();
  expect(observed.size).toBe(1);
  expect(host.querySelectorAll('#timer-renderer')).toHaveLength(1);
  face.destroy();
  expect(active.destroy).toHaveBeenCalledOnce();
});
it('rolls back the dial and theme on synchronous commit failure', async () => {
  await applyTheme('cloudlight');
  const old = host.firstChild;
  vi.spyOn(themes, 'activate').mockImplementationOnce(() => {
    throw new Error('Theme commit failed');
  });
  await expect(applyTheme('nightfall')).rejects.toThrow('Theme commit failed');
  expect(host.firstChild).toBe(old);
  expect(themes.getCurrentThemeName()).toBe('cloudlight');
  expect(document.documentElement.className).toBe('theme-cloudlight');
  expect(observed.size).toBe(1);
});
it('counts only visible time against the layout deadline', async () => {
  width = 0;
  const pending = applyTheme('nightfall');
  await vi.advanceTimersByTimeAsync(1000);
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(8000);
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  const result = expect(pending).rejects.toThrow('layout timed out');
  await vi.advanceTimersByTimeAsync(1000);
  await result;
  expect(create).not.toHaveBeenCalled();
});
it('cancels pending observation on shutdown', async () => {
  width = 0;
  const pending = applyTheme('nightfall');
  await vi.advanceTimersByTimeAsync(1);
  appearance.destroy();
  await expect(pending).rejects.toThrow('discarded');
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['shutdown', 'timeout'])('handles %s during a save-time dial repair', async (mode) => {
  const persist = vi.fn();
  const settings = new SettingsService({
    appearance,
    load: async () => defaults('en'),
    persist,
    notifications: vi.fn(),
  });
  await settings.initialize();
  settings.beginEdit();
  await settings.updateDraft({ theme: 'nightfall' });
  face.showDigital();
  width = 0;
  const observe = vi.fn();
  settings.subscribe(observe);
  const saving = settings.save();
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector('.timer-face-preview')).not.toBeNull();
  observe.mockClear();
  if (mode === 'shutdown') settings.destroy();
  else await vi.advanceTimersByTimeAsync(2_000);
  await saving;
  expect(persist).not.toHaveBeenCalled();
  if (mode === 'shutdown') {
    expect(observe).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  } else {
    expect(observe).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'editing',
        error: expect.objectContaining({ code: 'preview' }),
      })
    );
    settings.destroy();
  }
});
it('stops painting while hidden and resumes with one latest frame', async () => {
  await applyTheme('cloudlight');
  const active = create.mock.results[0]!.value;
  active.render.mockClear();
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  face.render(frame);
  face.render({ ...frame, progress: 0.9 });
  expect(active.render).not.toHaveBeenCalled();
  hidden = false;
  width = 300;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(create).toHaveBeenCalledOnce();
  expect(active.render).toHaveBeenCalledExactlyOnceWith({ ...frame, progress: 0.9 });
});
it('resumes after an observed zero-size layout', async () => {
  await applyTheme('cloudlight');
  const active = create.mock.results[0]!.value;
  width = 0;
  face.render(frame);
  active.render.mockClear();
  width = 300;
  resize();
  expect(active.render).toHaveBeenCalledOnce();
});
it('bounds automatic recovery and leaves digital controls to the caller', async () => {
  await applyTheme('cloudlight');
  const broken = () => {
    throw new Error('bad frame');
  };
  create.mock.results[0]!.value.render.mockImplementation(broken);
  face.render({ ...frame, progress: 0.3 });
  expect(create).toHaveBeenCalledTimes(2);
  create.mock.results[1]!.value.render.mockImplementation(broken);
  face.render({ ...frame, progress: 0.4 });
  face.render({ ...frame, progress: 0.5 });
  expect(failure).toHaveBeenCalledOnce();
  expect(host.childElementCount).toBe(0);
});

it('keeps the active clock after a failed candidate draw and continues cleanup after destroy throws', async () => {
  await applyTheme('cloudlight');
  const visible = host.firstChild;
  const release = vi.fn(() => {
    throw new Error('dispose');
  });
  create.mockReturnValueOnce({
    render: vi.fn(() => {
      throw new Error('first frame');
    }),

    destroy: release,
  });
  await expect(applyTheme('nightfall')).rejects.toThrow('first frame');
  expect(release).toHaveBeenCalledOnce();
  expect(host.firstChild).toBe(visible);
  expect(observed.size).toBe(1);
  expect(document.querySelector('.timer-face-preview')).toBeNull();
});

it('keeps the DOM dial intact on a resolution change at unchanged CSS size', async () => {
  await applyTheme('cloudlight');
  const active = create.mock.results[0]!.value;
  active.render.mockClear();
  const dial = host.firstChild;
  vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(3);
  resize();
  resize();
  expect(active.render).not.toHaveBeenCalled();
  expect(host.firstChild).toBe(dial);
});

it('cancels a stalled stylesheet and removes the incomplete link after five seconds', async () => {
  const manager = new ThemeManager();
  const request = manager.prepare('nightfall', new AbortController().signal);
  const rejected = expect(request).rejects.toThrow('Stylesheet timed out');
  await vi.advanceTimersByTimeAsync(5000);
  await rejected;
  expect(document.querySelector('link[href*="nightfall.css"]')).toBeNull();
});

it('releases a prepared candidate on display teardown even without a coordinator teardown', async () => {
  const write = pendingSave();
  const candidate = appearance.switchTheme('nightfall', write.save);
  await vi.advanceTimersByTimeAsync(0);
  expect(write.save).toHaveBeenCalledOnce();
  face.destroy();
  expect(document.querySelector('.timer-face-preview')).toBeNull();
  expect(create.mock.results[0]!.value.destroy).toHaveBeenCalledOnce();
  write.finish();
  await expect(candidate).rejects.toThrow();
});

it('notifies after a joint commit and isolates a failing theme listener', async () => {
  await applyTheme('cloudlight');
  const broken = () => {
    throw new Error('listener');
  };
  const seen = vi.fn(() => appearance.current());
  const stopBroken = themes.onChange(broken);
  const stopSeen = themes.onChange(seen);
  try {
    await applyTheme('nightfall');
    expect(seen).toHaveReturnedWith({ theme: 'nightfall', language: 'en', dial: true });
    expect(themes.getCurrentThemeName()).toBe('nightfall');
    expect(observed.size).toBe(1);
  } finally {
    stopBroken();
    stopSeen();
  }
});

it('keeps the original dial and releases the candidate when the quick write fails', async () => {
  await applyTheme('cloudlight');
  const visible = host.firstChild;
  const write = vi.fn(async () => {
    expect(host.firstChild).toBe(visible);
    expect(document.querySelector('.timer-face-preview')).not.toBeNull();
    throw new Error('disk full');
  });
  await expect(appearance.switchTheme('nightfall', write)).rejects.toThrow('disk full');
  expect(write).toHaveBeenCalledOnce();
  expect(host.firstChild).toBe(visible);
  expect(themes.getCurrentThemeName()).toBe('cloudlight');
  expect(create.mock.results[1]!.value.destroy).toHaveBeenCalledOnce();
  expect(document.querySelector('.timer-face-preview')).toBeNull();
  expect(observed.size).toBe(1);
});

it('commits a measurable preview behind a settings window while pausing ongoing painting', async () => {
  await applyTheme('cloudlight');
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  const preview = applyTheme('nightfall');
  await vi.advanceTimersByTimeAsync(0);
  expect(appearance.current().theme).toBe('nightfall');
  await preview;
  const active = create.mock.results[1]!.value;
  active.render.mockClear();
  face.render({ ...frame, progress: 0.8 });
  expect(active.render).not.toHaveBeenCalled();
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(active.render).toHaveBeenCalledExactlyOnceWith({ ...frame, progress: 0.8 });
});

it('distinguishes a pending preview from a missing dial and repairs only edited fields', async () => {
  await applyTheme('cloudlight');
  const saved = { theme: 'cloudlight', language: 'en' } as const;
  const draft = { theme: 'nightfall', language: 'en' } as const;
  const failed = vi.fn();
  const preview = appearance.preview('theme', draft, failed);
  expect(appearance.inspect(draft)).toMatchObject({
    current: { theme: 'cloudlight', dial: true },
    pending: ['theme'],
    unapplied: ['theme'],
  });
  expect(await preview).toBe(true);
  expect(failed).not.toHaveBeenCalled();
  face.showDigital();
  expect(appearance.inspect(draft)).toMatchObject({
    current: { theme: 'nightfall', dial: false },
    pending: [],
    unapplied: ['theme'],
  });
  await appearance.settle(draft, draft);
  expect(appearance.inspect(draft).current.dial).toBe(false);
  await appearance.settle(draft, saved);
  expect(appearance.inspect(draft).unapplied).toEqual([]);
  expect(observed.size).toBe(1);
});
