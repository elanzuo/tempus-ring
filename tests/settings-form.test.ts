import { expect, it, vi } from 'vitest';
import { SettingsForm } from '../src/components/settings-form';
import { i18n } from '../src/i18n';
import type { ReminderControls } from '../src/types/reminder-types';
import { defaults } from '../src/services/settings-validation';
import { SettingsError, type SettingsSnapshot } from '../src/types/settings-types';

function setup() {
  const actions = {
    change: vi.fn(),
    save: vi.fn(),
    retry: vi.fn(),
    discard: vi.fn(),
    cancel: vi.fn(),
  };
  const notifications = {
    getPermission: vi.fn<ReminderControls['getPermission']>(() => 'default'),
    requestPermission: vi.fn(async (): Promise<NotificationPermission> => 'denied'),
    testNotification: vi.fn(async () => {}),
  };
  const host = document.createElement('div');
  const form = new SettingsForm(['cloudlight', 'nightfall'], notifications, actions);
  form.mount(host);
  const saved = { ...defaults('en'), workDuration: 65, shortBreakDuration: 9 };
  const state: SettingsSnapshot = {
    status: 'editing',
    saved,
    draft: saved,
    dirty: false,
    error: null,
    appearance: { theme: saved.theme, language: saved.language, dial: true },
    failures: [],
    retryable: [],
    retrying: [],
    busy: false,
    previewing: false,
    canDiscard: false,
  };
  const render = (patch: Partial<SettingsSnapshot> = {}) => form.render({ ...state, ...patch });
  render();
  const control = (selector: string) =>
    host.querySelector<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(selector)!;
  return { form, host, actions, notifications, render, control, saved };
}

it('keeps partial edits through preview rollback and reloads stored seconds on reopen', () => {
  const { control, actions, render, form, saved } = setup();
  const work = control('#work-duration');
  expect(work.value).toBe('1.083');
  expect(control('#short-break-duration').value).toBe('0.15');
  expect(actions.change).not.toHaveBeenCalled();
  work.value = '';
  work.dispatchEvent(new Event('input'));
  form.translate();
  render({ draft: { ...saved, theme: 'nightfall' } });
  expect(control('#theme-select').value).toBe('nightfall');
  render({ error: new SettingsError('preview') });
  expect(control('#theme-select').value).toBe(saved.theme);
  expect(work.value).toBe('');
  work.value = '40';
  work.dispatchEvent(new Event('input'));
  expect(actions.change).toHaveBeenLastCalledWith({ workDuration: 2400 });
  render({ draft: null, status: 'closed' });
  render();
  expect(work.value).toBe('1.083');
});

it('routes submit, close, cancel, retry and discard once and displays recovery feedback', () => {
  const { host, actions, render, control, form } = setup();
  const discard = control('.settings-discard');
  discard.scrollIntoView = vi.fn();
  render({
    failures: ['timer'],
    retryable: ['timer'],
    canDiscard: true,
    error: new SettingsError('restore'),
  });
  form.translate();
  expect(host.querySelector('[role=alert]')?.textContent).toBe(i18n.t('settings.feedback.restore'));
  expect(control('.settings-footer .settings-btn-secondary').textContent).toBe(
    i18n.t('settings.feedback.restoreAgain')
  );
  expect(discard.hidden).toBe(false);
  expect(discard.scrollIntoView).toHaveBeenCalledTimes(1);
  discard.click();
  control('.settings-reapply').click();
  control('.settings-close-btn').click();
  control('.settings-footer .settings-btn-secondary').click();
  const submit = new Event('submit', { cancelable: true });
  host.querySelector('form')!.dispatchEvent(submit);
  expect(submit.defaultPrevented).toBe(true);
  expect(actions.save).toHaveBeenCalledTimes(1);
  expect(actions.retry).toHaveBeenCalledTimes(1);
  expect(actions.discard).toHaveBeenCalledTimes(1);
  expect(actions.cancel).toHaveBeenCalledTimes(2);
});

it('locks only affected fields during retry and all controls while saving', () => {
  const { host, control, render, actions } = setup();
  render({ retrying: ['timer', 'language'] });
  for (const selector of [
    '#work-duration',
    '#auto-start-breaks',
    '#language-select',
    '.settings-close-btn',
    '[type=submit]',
  ])
    expect(control(selector).disabled).toBe(true);
  for (const selector of ['#sound-enabled', '#theme-select', '.permission-request-btn'])
    expect(control(selector).disabled).toBe(false);
  render({ busy: true, status: 'saving' });
  expect(host.querySelectorAll('button:enabled, input:enabled, select:enabled')).toHaveLength(0);
  host.querySelector('form')!.dispatchEvent(new Event('submit'));
  expect(actions.save).not.toHaveBeenCalled();
  render();
  expect(control('[type=submit]').disabled).toBe(false);
  expect(control('#work-duration').disabled).toBe(false);
});

it('retains the notification lock across permission resolution and translation', async () => {
  const { notifications, control, form, render } = setup();
  control('.permission-request-btn').click();
  render({ retrying: ['notifications'] });
  notifications.getPermission.mockReturnValue('denied');
  await vi.waitFor(() =>
    expect(control('.permission-request-btn').textContent).toBe(
      i18n.t('settings.notificationPermission.permission.openSettings')
    )
  );
  form.translate();
  expect(control('.permission-request-btn').disabled).toBe(true);
  expect(control('#notifications-enabled').disabled).toBe(true);
  expect(control('#work-duration').disabled).toBe(false);
  render();
  expect(control('.permission-request-btn').disabled).toBe(false);
  expect(notifications.requestPermission).toHaveBeenCalledTimes(1);
});

it('renders local icons once without touching other components during translation', () => {
  const outside = document.createElement('i');
  outside.dataset.lucide = 'bell';
  const sibling = document.createElement('div');
  sibling.append(outside);
  document.body.append(sibling);
  try {
    const { host, form, render } = setup();
    const icons = Array.from(host.querySelectorAll('svg[data-lucide]'));
    expect(icons.map((icon) => icon.getAttribute('data-lucide'))).toEqual([
      'settings', 'x', 'brush', 'clock', 'play', 'bell',
    ]);
    form.translate();
    render({ draft: null, status: 'closed' });
    render();
    expect(sibling.firstChild).toBe(outside);
    expect(icons.every((icon) => host.contains(icon))).toBe(true);
  } finally {
    sibling.remove();
  }
});
