import { expect, it } from 'vitest';
import { CompletionReminder } from '../src/services/completion-reminder';
import rows from './completion-reminders.json';

it.each(rows)('$case freezes preferences and attempts each channel at most once', (row) => {
  let now = 0;
  const reminder = new CompletionReminder(() => now);
  const prefs = {
    notificationsEnabled: row.notification,
    soundEnabled: row.sound,
    volume: 0.2,
    language: 'ja',
  };
  reminder.configure(prefs);
  const first = reminder.complete(1)!;
  reminder.configure({
    ...prefs,
    volume: 1,
    language: 'en',
    notificationsEnabled: false,
    soundEnabled: false,
  });
  expect(first.volume).toBe(0.2);
  expect(first.language).toBe('ja');
  expect(reminder.complete(1)).toBeUndefined();
  if (row.newer) reminder.complete(2);
  now = row.delay;
  expect([first.claim('notification', !row.denied), first.claim('sound')]).toEqual(row.expected);
  expect(first.claim('notification')).toBe(false);
  expect(first.claim('sound')).toBe(false);
  expect(reminder.complete(3)?.language).toBe('en');
});

it('invalidates preparations on shutdown without replaying them on restart', () => {
  const first = new CompletionReminder();
  first.configure({ notificationsEnabled: true, soundEnabled: true, language: 'en', volume: 1 });
  const ticket = first.complete(1)!;
  first.shutdown();
  expect(ticket.claim('sound')).toBe(false);
  expect(first.complete(2)).toBeUndefined();
  const next = new CompletionReminder();
  next.configure({ notificationsEnabled: true, soundEnabled: true, language: 'en', volume: 1 });
  expect(next.complete(1)?.claim('notification')).toBe(true);
});

it('stops preparing old sound when a newer muted period finishes', () => {
  const reminder = new CompletionReminder();
  const prefs = { notificationsEnabled: false, soundEnabled: true, language: 'en', volume: 1 };
  reminder.configure(prefs);
  const first = reminder.complete(1)!;
  expect(first.signal.aborted).toBe(false);
  reminder.configure({ ...prefs, soundEnabled: false });
  reminder.complete(2);
  expect(first.signal.aborted).toBe(true);
});
