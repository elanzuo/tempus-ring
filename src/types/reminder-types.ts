export type ReminderPermission = NotificationPermission | 'unavailable' | 'unknown';

/** The settings panel can inspect permissions and test delivery, never issue completions. */
export interface ReminderControls {
  getPermission(): ReminderPermission;
  requestPermission?(): Promise<NotificationPermission | undefined>;
  testNotification(): Promise<void>;
}

/** A ticket represents one natural completion, independent of later preference changes. */
export interface ReminderTicket {
  readonly signal: AbortSignal;
  readonly language: string;
  readonly volume: number;
  readonly soundEnabled: boolean;
  claim(channel: 'notification' | 'sound', available?: boolean): boolean;
}
