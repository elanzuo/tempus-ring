import type { ReminderTicket } from '../types/reminder-types';
import type { UserPreferences } from '../types/settings-types';

const VALIDITY_MS = 30_000;

type Preferences = Pick<
  UserPreferences,
  'language' | 'volume' | 'notificationsEnabled' | 'soundEnabled'
>;

/** A completion supersedes earlier preparations even when both channels are muted. */
export class CompletionReminder {
  private latest = 0;
  private pending?: AbortController;
  private timeout: number | undefined;
  private preferences?: Readonly<Preferences>;
  private closed = false;
  constructor(private readonly now = () => performance.now()) {}

  private cancel() {
    window.clearTimeout(this.timeout);
    this.pending?.abort();
  }

  /** Only committed preferences can affect future completions. */
  configure(value: Preferences) {
    const { language, volume, notificationsEnabled, soundEnabled } = value;
    this.preferences = Object.freeze({ language, volume, notificationsEnabled, soundEnabled });
  }

  /** Manual tests use the latest saved channels without consuming a completion. */
  get saved() {
    return this.preferences;
  }

  /** Claim each channel immediately before its irreversible platform call. */
  complete(id: number): ReminderTicket | undefined {
    if (this.closed || id <= this.latest) return;
    this.latest = id;
    this.cancel();
    if (!this.preferences) return;
    const { language, volume, notificationsEnabled, soundEnabled } = this.preferences;
    const expires = this.now() + VALIDITY_MS;
    const controller = new AbortController();
    this.pending = controller;
    if (soundEnabled) this.timeout = window.setTimeout(() => controller.abort(), VALIDITY_MS);
    const pending = { notification: notificationsEnabled, sound: soundEnabled };
    return {
      signal: controller.signal,
      language,
      volume,
      soundEnabled,
      claim: (channel: keyof typeof pending, available = true) => {
        if (channel === 'sound' && id === this.latest) window.clearTimeout(this.timeout);
        const enabled = pending[channel];
        pending[channel] = false;
        return enabled && available && !controller.signal.aborted && this.now() < expires;
      },
    };
  }
  /** Discard in-flight preparations on unload. */
  shutdown() {
    this.closed = true;
    this.cancel();
  }
}
