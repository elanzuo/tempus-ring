import { afterEach, expect, it, vi } from 'vitest';
import { defaults } from '../src/services/settings-validation';
import { StorageService, webStorage } from '../src/services/storage-service';
import { TimerClock, TimerConfigError } from '../src/services/timer-clock';
import { TimerService } from '../src/services/timer-service';
import type { ConfigurableTimerDriver } from '../src/types/timer-types';

afterEach(() => localStorage.clear());

it('injects the driver once and rolls back a rejected patch without losing valid fields', async () => {
  const configure = vi
    .fn<NonNullable<ConfigurableTimerDriver['configure']>>()
    .mockResolvedValue(undefined);
  const driver: ConfigurableTimerDriver = {
    init: vi.fn(),
    refresh: vi.fn(),
    configure,
    destroy: vi.fn(),
    execute: vi.fn(),
  };
  const factory = vi.fn(() => driver);
  const timer = new TimerService(factory, { workDuration: 0, shortBreakDuration: 15 });
  expect(factory).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workDuration: 1500, shortBreakDuration: 15 }),
    expect.any(Function),
    expect.any(Function)
  );
  await timer.updateConfig({
    workDuration: 7201,
    sessionsUntilLongBreak: 11,
    autoStartBreaks: true,
  });
  const valid = timer.getConfig();
  expect(valid).toMatchObject({
    workDuration: 7201,
    sessionsUntilLongBreak: 4,
    autoStartBreaks: true,
  });
  expect(configure).toHaveBeenCalledExactlyOnceWith(valid);
  configure.mockRejectedValueOnce(new Error('driver unavailable'));
  await expect(timer.updateConfig({ workDuration: 120 })).rejects.toThrow('driver unavailable');
  expect(timer.getConfig()).toEqual(valid);
  timer.destroy();
  expect(driver.destroy).toHaveBeenCalledOnce();
});

it.each([0, -1, 1.5, NaN, Infinity, 2 ** 32])(
  'rejects invalid duration %s on construction and update',
  (value) => {
    const config = defaults('en');
    const invalid = { ...config, longBreakDuration: value };
    expect(() => new TimerClock(invalid)).toThrow(TimerConfigError);
    const clock = new TimerClock(config);
    const result = clock.process({ intent: 'configure', config: invalid }, 0);
    expect(result.error).toBeInstanceOf(TimerConfigError);
    expect(result.changed).toBe(false);
  }
);

it('does not let an invalid import overwrite saved settings', async () => {
  const storage = new StorageService(webStorage);
  const prefs = { ...defaults('en'), workDuration: 7200, sessionsUntilLongBreak: 10 };
  await storage.savePreferences(prefs);
  const invalid = { ...prefs, workDuration: 7201 };
  await expect(storage.importData({ preferences: invalid })).rejects.toMatchObject({
    code: 'invalid',
  });
  expect(await storage.loadPreferences()).toEqual(prefs);
  await expect(storage.savePreferences(invalid)).rejects.toMatchObject({ code: 'invalid' });
  expect(await storage.loadPreferences()).toEqual(prefs);
});
