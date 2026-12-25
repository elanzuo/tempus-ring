import { i18n } from '../i18n';
import { TimerPhase } from '../types';
import type { ReminderControls, ReminderTicket } from '../types/reminder-types';
import type { UserPreferences } from '../types/settings-types';
import type { TimerCompletion } from '../types/timer-types';
import { CompletionReminder } from './completion-reminder';

export class NotificationService implements ReminderControls {
  private readonly reminders = new CompletionReminder();
  private permission: NotificationPermission = 'default';
  private audioContext: AudioContext | null = null;
  private soundCache: Map<string, AudioBuffer> = new Map();

  private readonly unlockAudio = () => {
    if (this.audioContext?.state === 'suspended') {
      this.audioContext.resume().catch((error) => console.warn('Audio resume failed', error));
    }
  };

  constructor() {
    window.addEventListener('pointerdown', this.unlockAudio);
    window.addEventListener('keydown', this.unlockAudio);
    if ('Notification' in window) this.permission = Notification.permission;
    else console.warn('Notifications not supported in this environment');
  }

  /** Only a direct user action should prompt for browser permission. */
  public async requestPermission(): Promise<NotificationPermission> {
    if (!('Notification' in window)) {
      console.warn('Notifications not supported');
      return 'denied';
    }

    try {
      this.permission = await Notification.requestPermission();
      return this.permission;
    } catch (error) {
      console.error('Failed to request notification permission:', error);
      this.permission = 'denied';
      return 'denied';
    }
  }

  /** Report browser permission independently of saved channel settings. */
  public getPermission(): NotificationPermission {
    return this.permission;
  }

  /** Install preferences only after persistence, independently of preview language. */
  configure(value: UserPreferences) {
    this.reminders.configure(value);
    if (value.soundEnabled && !this.audioContext) this.initializeAudio();
    return !value.soundEnabled || !!this.audioContext;
  }

  /** The browser clock is the only producer of local automatic reminders. */
  async complete(event: TimerCompletion) {
    if (!Object.values(TimerPhase).includes(event.phase)) return;
    const ticket = this.reminders.complete(event.id);
    if (!ticket) return;
    if (ticket.claim('notification', this.permission === 'granted')) {
      this.showCompletion(event, ticket.language);
    }
    if (ticket.soundEnabled) await this.playNotificationSound(event.phase, ticket);
  }

  private showCompletion({ phase, totalCompleted }: TimerCompletion, locale: string) {
    const translate = (key: string, params?: Record<string, number>) => i18n.t(key, params, locale);
    switch (phase) {
      case TimerPhase.WORK:
        this.showNotification(translate('notifications.workComplete.title'), {
          body: translate('notifications.workComplete.body', { sessions: totalCompleted }),
          tag: 'work-complete',
          requireInteraction: true,
          silent: true,
        });
        break;
      case TimerPhase.SHORT_BREAK:
        this.showNotification(translate('notifications.breakComplete.title'), {
          body: translate('notifications.breakComplete.body'),
          tag: 'break-complete',
          silent: true,
        });
        break;
      case TimerPhase.LONG_BREAK:
        this.showNotification(translate('notifications.longBreakComplete.title'), {
          body: translate('notifications.longBreakComplete.body'),
          tag: 'long-break-complete',
          silent: true,
        });
        break;
    }
  }

  private showNotification(title: string, options: NotificationOptions) {
    try {
      const notification = new Notification(title, options);
      // Handle notification click
      notification.addEventListener('click', () => {
        this.handleNotificationClick(notification);
      });

      // Auto-close after 5 seconds if not requiring interaction
      if (!options.requireInteraction) {
        setTimeout(() => {
          notification.close();
        }, 5000);
      }
    } catch (error) {
      console.error('Failed to show notification:', error);
    }
  }

  private handleNotificationClick(notification: Notification): void {
    // Bring the application to focus
    if (window) {
      window.focus();
    }

    // Close the notification
    notification.close();

    // Emit custom event for application to handle
    window.dispatchEvent(
      new CustomEvent('notificationClick', {
        detail: { tag: notification.tag },
      })
    );
  }

  private initializeAudio(): void {
    try {
      // @ts-expect-error webkitAudioContext is not in standard types but exists in older browsers
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    } catch (error) {
      console.warn('Failed to initialize audio context:', error);
      this.audioContext = null;
    }
  }

  private async playNotificationSound(state: TimerPhase, ticket: ReminderTicket): Promise<void> {
    if (!this.audioContext) this.initializeAudio();
    if (!this.audioContext) return;

    try {
      const soundUrl =
        state === TimerPhase.WORK ? '/sounds/work-complete.mp3' : '/sounds/break-complete.mp3';
      const buffer =
        this.soundCache.get(soundUrl) ?? (await this.loadSound(soundUrl, ticket.signal));
      const context = this.audioContext;
      if (!buffer || !context || ticket.signal.aborted) return;
      this.soundCache.set(soundUrl, buffer);
      if (context.state === 'suspended') await this.whenRunning(context, ticket.signal);
      if (ticket.claim('sound', context.state === 'running'))
        this.playAudioBuffer(buffer, ticket.volume);
    } catch (error) {
      console.warn('Failed to play notification sound:', error);
    }
  }

  private whenRunning(context: AudioContext, signal: AbortSignal) {
    if (signal.aborted) return;
    return new Promise<void>((resolve) => {
      const done = () => {
        context.removeEventListener('statechange', done);
        signal.removeEventListener('abort', done);
        resolve();
      };
      signal.addEventListener('abort', done);
      context.addEventListener('statechange', done);
      // User gestures also resume the context when autoplay is blocked.
      void context.resume().catch((error) => console.warn('Audio resume failed', error));
    });
  }

  private async loadSound(url: string, signal: AbortSignal): Promise<AudioBuffer | null> {
    if (!this.audioContext) {
      return null;
    }

    try {
      const response = await fetch(url, { signal });
      if (!response.ok) {
        throw new Error(`Failed to load sound: ${response.status}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      if (signal.aborted) return null;
      return await this.audioContext.decodeAudioData(arrayBuffer);
    } catch (error) {
      if (signal.aborted) return null;
      console.warn(`Failed to load sound from ${url}:`, error);
      return null;
    }
  }

  private playAudioBuffer(audioBuffer: AudioBuffer, volume: number): void {
    if (!this.audioContext) {
      return;
    }

    try {
      const source = this.audioContext.createBufferSource();
      const gainNode = this.audioContext.createGain();

      source.buffer = audioBuffer;
      gainNode.gain.value = volume;

      source.connect(gainNode);
      gainNode.connect(this.audioContext.destination);

      source.start(0);
    } catch (error) {
      console.warn('Failed to play audio buffer:', error);
    }
  }

  /** Manual tests follow the visible language and never advance the completion ID. */
  public async testNotification(): Promise<void> {
    const saved = this.reminders.saved;
    if (saved?.notificationsEnabled && this.permission === 'granted') {
      this.showNotification(i18n.t('notifications.test.title'), {
        body: i18n.t('notifications.test.body'),
        tag: 'test-notification',
        requireInteraction: false,
      });
    }
    if (saved?.soundEnabled) this.playTestSound(saved.volume);
  }

  private playTestSound(volume: number): void {
    if (!this.audioContext) {
      return;
    }

    try {
      const oscillator = this.audioContext.createOscillator();
      const gainNode = this.audioContext.createGain();

      oscillator.frequency.setValueAtTime(800, this.audioContext.currentTime);
      oscillator.type = 'sine';

      gainNode.gain.setValueAtTime(0, this.audioContext.currentTime);
      gainNode.gain.linearRampToValueAtTime(volume * 0.3, this.audioContext.currentTime + 0.01);
      gainNode.gain.linearRampToValueAtTime(0, this.audioContext.currentTime + 0.2);

      oscillator.connect(gainNode);
      gainNode.connect(this.audioContext.destination);

      oscillator.start(this.audioContext.currentTime);
      oscillator.stop(this.audioContext.currentTime + 0.2);
    } catch (error) {
      console.warn('Failed to play test sound:', error);
    }
  }

  /** Cancel pending delivery before releasing the browser audio resources. */
  public destroy(): void {
    this.reminders.shutdown();
    window.removeEventListener('pointerdown', this.unlockAudio);
    window.removeEventListener('keydown', this.unlockAudio);
    this.soundCache.clear();

    // Close audio context
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch((error) => {
        console.warn('Failed to close audio context:', error);
      });
    }

    this.audioContext = null;
  }
}
