import { expect, it, vi } from 'vitest';
import { DesktopReminders } from '../src/services/desktop-reminders';
import { defaults } from '../src/services/settings-validation';

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));

it('observes an audio failure and tests notifications without replaying a completion', async () => {
  const stop = vi.fn();
  listen.mockResolvedValue(stop);
  const report = vi.fn();
  const controls = new DesktopReminders();
  controls.observe(report);
  expect(controls.getPermission()).toBe('unknown');
  type Status = { sound: boolean; notification: boolean };
  const ok = { sound: false, notification: false };
  let resolve!: (failed: Status) => void;
  invoke.mockReturnValueOnce(
    new Promise<Status>((done) => {
      resolve = done;
    })
  );
  const pending = controls.configure(defaults('en'), false);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  listen.mock.calls[0][1]({ payload: { sound: true, notification: true } });
  resolve(ok);
  expect(controls.getPermission()).toBe('unavailable');
  expect(await pending).toBe(false);
  expect(report).toHaveBeenCalledWith(true);
  invoke.mockResolvedValueOnce(ok);
  expect(await controls.configure(defaults('en'), true)).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith('reminder_unavailable', { retry: true });
  await controls.testNotification();
  expect(invoke).toHaveBeenLastCalledWith('test_notification', { language: 'en' });
  controls.destroy();
  expect(stop).toHaveBeenCalledOnce();
});
