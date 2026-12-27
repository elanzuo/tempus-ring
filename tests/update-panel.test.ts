import { expect, it, vi } from 'vitest';
import { UpdatePanel } from '../src/components/update-panel';
import { i18n } from '../src/i18n';

it('shows release notes as text and requires confirmation with a clean draft', async () => {
  await i18n.init();
  const host = document.createElement('div');
  const send = vi.fn(async () => {});
  const panel = new UpdatePanel(host, send);
  panel.render({
    phase: 'ready',
    version: '0.1.3',
    notes: '<b>Fix</b>',
    percent: 100,
    checked: 0,
    options: { automatic: true, autoDownload: true, preview: true },
  });
  const install = host.querySelector<HTMLButtonElement>('[data-update="install"]')!;
  expect(host.textContent).toContain('<b>Fix</b>');
  expect(install.hidden).toBe(false);
  panel.lock(true);
  install.click();
  expect(send).not.toHaveBeenCalled();
  panel.lock(false);
  install.click();
  expect(send).toHaveBeenCalledWith('install');
});

it('sends channel changes without installing and supports a manual download', () => {
  const host = document.createElement('div');
  const send = vi.fn(async () => {});
  const panel = new UpdatePanel(host, send);
  panel.render({
    phase: 'available',
    version: '0.1.3',
    notes: '',
    percent: 0,
    checked: 0,
    options: { automatic: false, autoDownload: false, preview: true },
  });
  const channel = host.querySelector('select')!;
  channel.value = 'stable';
  channel.dispatchEvent(new Event('change'));
  expect(send).toHaveBeenCalledWith({
    configure: { automatic: false, autoDownload: false, preview: false },
  });
  expect(host.querySelector<HTMLButtonElement>('[data-update="install"]')!.hidden).toBe(true);
  host.querySelector<HTMLButtonElement>('[data-update="download"]')!.click();
  expect(send).toHaveBeenLastCalledWith('download');
});

it('shows a local reset time and prevents duplicate checks until the limit clears', async () => {
  await i18n.init();
  vi.useFakeTimers();
  try {
    const host = document.createElement('div');
    const send = vi.fn(async () => {});
    const panel = new UpdatePanel(host, send);
    const at = Math.floor(Date.now() / 1000) + 60;
    panel.render({
      phase: 'idle',
      checkError: 'limited',
      retry: { at, limited: true },
      version: '',
      notes: '',
      percent: 0,
      checked: 0,
      options: { automatic: false, autoDownload: true, preview: true },
    });
    expect(host.textContent).toContain('GitHub');
    expect(host.textContent).toContain(
      new Date(at * 1000).toLocaleTimeString(i18n.getCurrentLocale())
    );
    const check = host.querySelector<HTMLButtonElement>('[data-update="check"]')!;
    check.click();
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(61000);
    check.click();
    expect(send).toHaveBeenCalledWith('check');
  } finally {
    vi.useRealTimers();
  }
});
