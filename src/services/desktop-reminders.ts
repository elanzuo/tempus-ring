import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { i18n } from '../i18n';
import type { ReminderControls } from '../types/reminder-types';
import type { UserPreferences } from '../types/settings-types';

interface Unavailable {
  sound: boolean;
  notification: boolean;
}

/** Desktop windows observe device health and can request a manual test only. */
export class DesktopReminders implements ReminderControls {
  private stop?: UnlistenFn;
  private closed = false;
  private failure: Unavailable = { sound: false, notification: false };
  private ready?: Promise<void>;
  private notices = false;
  private version = 0;
  private enabled = false;
  private report: ((failed: boolean) => void) | undefined;
  /** A plugin grant does not establish OS permission. */
  getPermission() {
    return this.failure.notification && this.notices
      ? ('unavailable' as const)
      : ('unknown' as const);
  }
  /** A test has no period identity and never consumes a real reminder. */
  async testNotification() {
    await invoke('test_notification', { language: i18n.getCurrentLocale() });
  }
  /** Subscribe before querying so late replies cannot undo a recovery. */
  observe(report: (failed: boolean) => void) {
    this.report = report;
    this.ready = listen<Unavailable>('reminder-unavailable', ({ payload }) => {
      this.version++;
      this.failure = payload;
      this.report?.(this.enabled && payload.sound);
    })
      .then((stop) => {
        if (this.closed) stop();
        else this.stop = stop;
      })
      .catch((error) => console.error('Audio status subscription failed', error));
  }
  /** Saving preferences already updates the native clock. Only probe on explicit retry. */
  async configure(value: UserPreferences, retry: boolean) {
    this.enabled = value.soundEnabled;
    this.notices = value.notificationsEnabled;
    await this.ready;
    if (this.closed) return true;
    const version = ++this.version;
    const failed = await invoke<Unavailable>('reminder_unavailable', {
      retry: retry && this.enabled,
    });
    if (version === this.version) this.failure = failed;
    return !this.enabled || !this.failure.sound;
  }
  /** Detach this window without touching the running native workers. */
  destroy() {
    this.closed = true;
    this.report = undefined;
    this.stop?.();
  }
}
