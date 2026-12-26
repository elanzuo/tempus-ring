import { expect, it, vi } from 'vitest';
import { TrayLanguage } from '../src/services/tray-language';

it('restores tray language after an in-flight preview and ignores stale drafts', async () => {
  let finish!: () => void;
  const apply = vi.fn(async (_language: string) => {});
  apply.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const tray = new TrayLanguage(apply);
  tray.update('ja');
  await vi.waitFor(() => expect(apply).toHaveBeenCalledWith('ja'));
  tray.update('zh-TW');
  tray.update('en');
  tray.update('en');
  expect(apply).toHaveBeenCalledOnce();
  finish();
  await vi.waitFor(() => expect(apply.mock.calls).toEqual([['ja'], ['en']]));
  tray.update('zh-CN');
  tray.destroy();
  await Promise.resolve();
  expect(apply).toHaveBeenCalledTimes(2);
});

it('allows the same language to be retried after native delivery fails', async () => {
  const failure = new Error('menu unavailable');
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  const apply = vi.fn(async (_language: string) => {}).mockRejectedValueOnce(failure);
  const tray = new TrayLanguage(apply);
  try {
    tray.update('ja');
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(expect.any(String), failure));
    tray.update('ja');
    await vi.waitFor(() => expect(apply.mock.calls).toEqual([['ja'], ['ja']]));
  } finally {
    tray.destroy();
    report.mockRestore();
  }
});
