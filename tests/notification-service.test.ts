import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NotificationService } from '../src/services/notification-service';
import { defaults } from '../src/services/settings-validation';
import { TimerPhase } from '../src/types/timer-types';

const prefs = defaults('en');
const work = { id: 1, phase: TimerPhase.WORK, duration: 1500, totalCompleted: 2 };

function browser() {
  const notice = Object.assign(new EventTarget(), { close: vi.fn(), tag: 'work-complete' });
  const Notification = Object.assign(
    vi.fn(function () {
      return notice;
    }),
    {
      permission: 'default',
      requestPermission: vi.fn(async () => 'granted'),
    }
  );
  const source = { connect: vi.fn(), start: vi.fn() };
  const gain = { value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() };
  const oscillator = {
    ...source,
    start: vi.fn(),
    stop: vi.fn(),
    frequency: { setValueAtTime: vi.fn() },
  };
  const context = Object.assign(new EventTarget(), {
    state: 'running',
    currentTime: 0,
    destination: {},
    close: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    createBufferSource: () => source,
    createGain: () => ({ gain, connect: vi.fn() }),
    createOscillator: () => oscillator,
    decodeAudioData: vi.fn(async () => ({ duration: 1 })),
  });
  const AudioContext = vi.fn(function () {
    return context;
  });
  const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
  vi.stubGlobal('Notification', Notification);
  vi.stubGlobal('AudioContext', AudioContext);
  vi.stubGlobal('fetch', fetch);
  return { Notification, notice, AudioContext, context, source, oscillator, gain, fetch };
}

let platform: ReturnType<typeof browser>;
let service: NotificationService;

beforeEach(() => {
  vi.useFakeTimers();
  platform = browser();
  service = new NotificationService();
});

afterEach(() => {
  service.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function enable() {
  service.configure(prefs);
  await service.requestPermission();
}

it('starts muted without prompting or allocating audio before settings load', async () => {
  await service.complete(work);
  await service.testNotification();
  expect(service.getPermission()).toBe('default');
  expect(platform.Notification.requestPermission).not.toHaveBeenCalled();
  expect(platform.Notification).not.toHaveBeenCalled();
  expect(platform.AudioContext).not.toHaveBeenCalled();
});

it('only requests permission explicitly', async () => {
  service.configure(prefs);
  expect(platform.Notification.requestPermission).not.toHaveBeenCalled();
  expect(await service.requestPermission()).toBe('granted');
  expect(service.getPermission()).toBe('granted');
});

it('reads an existing grant without a prompt', async () => {
  service.destroy();
  platform.Notification.permission = 'granted';
  service = new NotificationService();
  service.configure(prefs);
  await service.complete(work);
  expect(platform.Notification.requestPermission).not.toHaveBeenCalled();
  expect(platform.Notification).toHaveBeenCalledOnce();
});

it('reports failed permission requests', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  platform.Notification.requestPermission.mockRejectedValueOnce(new Error('denied'));
  expect(await service.requestPermission()).toBe('denied');
  expect(service.getPermission()).toBe('denied');
  expect(error).toHaveBeenCalledOnce();
});

it('keeps sound available without the browser notification API', async () => {
  service.destroy();
  Reflect.deleteProperty(window, 'Notification');
  service = new NotificationService();
  service.configure(prefs);
  expect(await service.requestPermission()).toBe('denied');
  await service.complete(work);
  expect(platform.source.start).toHaveBeenCalledOnce();
});

it.each([
  [
    TimerPhase.WORK,
    'Work Session Complete!',
    "Time for a break. You've completed 2 session(s).",
    'work-complete',
  ],
  [TimerPhase.SHORT_BREAK, 'Break Complete!', 'Ready to get back to work?', 'break-complete'],
  [
    TimerPhase.LONG_BREAK,
    'Long Break Complete!',
    'Refreshed and ready for another cycle!',
    'long-break-complete',
  ],
] as const)('delivers %s once with no missing icon URL', async (phase, title, body, tag) => {
  await enable();
  await service.complete({ ...work, phase });
  await service.complete({ ...work, phase });
  expect(platform.Notification).toHaveBeenCalledExactlyOnceWith(title, {
    body,
    tag,
    silent: true,
    ...(phase === TimerPhase.WORK ? { requireInteraction: true } : {}),
  });
  expect(platform.source.start).toHaveBeenCalledOnce();
  expect(platform.fetch).toHaveBeenCalledWith(
    phase === TimerPhase.WORK ? '/sounds/work-complete.mp3' : '/sounds/break-complete.mp3',
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
  vi.advanceTimersByTime(5000);
  expect(platform.notice.close).toHaveBeenCalledTimes(phase === TimerPhase.WORK ? 0 : 1);
});

it.each([
  { notificationsEnabled: false, soundEnabled: false },
  { notificationsEnabled: false, soundEnabled: true },
  { notificationsEnabled: true, soundEnabled: false },
  { notificationsEnabled: true, soundEnabled: true },
])('honors independent saved channels $notificationsEnabled / $soundEnabled', async (channels) => {
  await service.requestPermission();
  service.configure({ ...prefs, ...channels });
  await service.complete(work);
  expect(platform.Notification).toHaveBeenCalledTimes(Number(channels.notificationsEnabled));
  expect(platform.source.start).toHaveBeenCalledTimes(Number(channels.soundEnabled));
  expect(platform.fetch).toHaveBeenCalledTimes(Number(channels.soundEnabled));
});

it('does not require notification permission for audio', async () => {
  service.configure(prefs);
  await service.complete(work);
  expect(platform.Notification).not.toHaveBeenCalled();
  expect(platform.source.start).toHaveBeenCalledOnce();
});

it('focuses the window, closes the notice and announces its tag on click', async () => {
  const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
  const listener = vi.fn();
  await enable();
  await service.complete(work);
  window.addEventListener('notificationClick', listener, { once: true });
  platform.notice.dispatchEvent(new Event('click'));
  expect(focus).toHaveBeenCalledOnce();
  expect(platform.notice.close).toHaveBeenCalledOnce();
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({ detail: { tag: 'work-complete' } })
  );
});

it('still plays sound when notification construction fails', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await enable();
  platform.Notification.mockImplementationOnce(function () {
    throw new Error('delivery failed');
  });
  await service.complete(work);
  expect(error).toHaveBeenCalledOnce();
  expect(platform.source.start).toHaveBeenCalledOnce();
});

it('shares decoded sound between short and long breaks', async () => {
  service.configure(prefs);
  await service.complete({ ...work, phase: TimerPhase.SHORT_BREAK });
  await service.complete({ ...work, id: 2, phase: TimerPhase.LONG_BREAK });
  expect(platform.context.decodeAudioData).toHaveBeenCalledOnce();
  expect(platform.source.start).toHaveBeenCalledTimes(2);
});

it.each(['network', 'decode'])(
  'isolates %s failure and retries on the next completion',
  async (failure) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await enable();
    const attempt = failure === 'network' ? platform.fetch : platform.context.decodeAudioData;
    attempt.mockRejectedValueOnce(new Error(failure));
    await service.complete(work);
    expect(warn).toHaveBeenCalledOnce();
    expect(platform.Notification).toHaveBeenCalledOnce();
    expect(platform.source.start).not.toHaveBeenCalled();
    await service.complete({ ...work, id: 2 });
    expect(platform.source.start).toHaveBeenCalledOnce();
  }
);

it('keeps the original volume if sound is disabled during decoding', async () => {
  service.configure({ ...prefs, volume: 0.2 });
  platform.context.decodeAudioData.mockImplementationOnce(async () => {
    service.configure({ ...prefs, soundEnabled: false, volume: 0 });
    return { duration: 1 };
  });
  await service.complete(work);
  await service.complete({ ...work, id: 2 });
  expect(platform.source.start).toHaveBeenCalledOnce();
  expect(platform.gain.value).toBe(0.2);
});

it.each(['expiry', 'newer', 'shutdown', 'resume'])(
  'settles suspended playback on %s',
  async (action) => {
    service.configure(prefs);
    platform.context.state = 'suspended';
    const pending = service.complete(work);
    await vi.advanceTimersByTimeAsync(0);
    expect(platform.context.resume).toHaveBeenCalledOnce();
    if (action === 'expiry') await vi.advanceTimersByTimeAsync(30000);
    if (action === 'shutdown') service.destroy();
    if (action === 'newer') {
      service.configure({ ...prefs, soundEnabled: false });
      await service.complete({ ...work, id: 2 });
    }
    platform.context.state = 'running';
    platform.context.dispatchEvent(new Event('statechange'));
    await pending;
    expect(platform.source.start).toHaveBeenCalledTimes(action === 'resume' ? 1 : 0);
  }
);

it('allows an explicit audio retry after initialization fails', () => {
  platform.AudioContext.mockImplementationOnce(function () {
    throw new Error('unavailable');
  });
  expect(service.configure(prefs)).toBe(false);
  expect(service.configure(prefs)).toBe(true);
});

it('creates audio only when enabled and reuses it across changes', () => {
  service.configure({ ...prefs, soundEnabled: false });
  expect(platform.AudioContext).not.toHaveBeenCalled();
  service.configure(prefs);
  service.configure({ ...prefs, volume: 0.8 });
  expect(platform.AudioContext).toHaveBeenCalledOnce();
});

it('runs manual tests without consuming the next real reminder', async () => {
  await enable();
  await service.testNotification();
  expect(platform.Notification).toHaveBeenCalledWith(
    'Tempus Ring Test',
    expect.objectContaining({
      body: 'This is a test notification to verify the system is working.',
      tag: 'test-notification',
    })
  );
  expect(platform.oscillator.start).toHaveBeenCalledOnce();
  await service.complete(work);
  expect(platform.Notification).toHaveBeenCalledTimes(2);
  expect(platform.source.start).toHaveBeenCalledOnce();
});

it('uses the latest saved channels for manual tests', async () => {
  await enable();
  service.configure({ ...prefs, soundEnabled: false });
  await service.testNotification();
  expect(platform.oscillator.start).not.toHaveBeenCalled();
  service.configure({ ...prefs, notificationsEnabled: false, volume: 0.5 });
  await service.testNotification();
  expect(platform.Notification).toHaveBeenCalledOnce();
  expect(platform.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.15, 0.01);
});

it('releases the audio context and stops accepting completions after shutdown', async () => {
  await enable();
  service.destroy();
  await service.complete(work);
  expect(platform.context.close).toHaveBeenCalledOnce();
  expect(platform.Notification).not.toHaveBeenCalled();
  expect(platform.fetch).not.toHaveBeenCalled();
});

it('reports audio closure failures', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  service.configure(prefs);
  platform.context.close.mockRejectedValueOnce(new Error('close failed'));
  service.destroy();
  await Promise.resolve();
  expect(warn).toHaveBeenCalledOnce();
});

it('ignores an invalid phase without consuming a valid completion', async () => {
  await enable();
  await service.complete({ ...work, phase: 'idle' as TimerPhase });
  expect(platform.fetch).not.toHaveBeenCalled();
  expect(platform.Notification).not.toHaveBeenCalled();
  await service.complete(work);
  expect(platform.Notification).toHaveBeenCalledOnce();
});

it('aborts a stale download even if the fetch implementation ignores cancellation', async () => {
  service.configure(prefs);
  const pending = service.complete(work);
  service.configure({ ...prefs, soundEnabled: false });
  await service.complete({ ...work, id: 2 });
  await pending;
  expect(platform.fetch).toHaveBeenCalledOnce();
  expect(platform.context.decodeAudioData).not.toHaveBeenCalled();
  expect(platform.source.start).not.toHaveBeenCalled();
});

it('cannot replay an old completion when the user unmutes sound', async () => {
  service.configure({ ...prefs, soundEnabled: false });
  await service.complete(work);
  service.configure(prefs);
  await service.complete(work);
  expect(platform.fetch).not.toHaveBeenCalled();
  await service.complete({ ...work, id: 2 });
  expect(platform.source.start).toHaveBeenCalledOnce();
});

it('resumes suspended audio on a user gesture and detaches listeners at shutdown', () => {
  service.configure(prefs);
  platform.context.state = 'suspended';
  window.dispatchEvent(new Event('pointerdown'));
  window.dispatchEvent(new Event('keydown'));
  expect(platform.context.resume).toHaveBeenCalledTimes(2);
  service.destroy();
  window.dispatchEvent(new Event('keydown'));
  expect(platform.context.resume).toHaveBeenCalledTimes(2);
});

it('does not let a manual test cancel a suspended automatic reminder', async () => {
  await enable();
  platform.context.state = 'suspended';
  const pending = service.complete(work);
  await vi.advanceTimersByTimeAsync(0);
  await service.testNotification();
  platform.context.state = 'running';
  platform.context.dispatchEvent(new Event('statechange'));
  await pending;
  expect(platform.oscillator.start).toHaveBeenCalledOnce();
  expect(platform.source.start).toHaveBeenCalledOnce();
});
