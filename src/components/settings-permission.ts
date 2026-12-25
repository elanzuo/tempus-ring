import { i18n } from '../i18n';
import type { ReminderControls } from '../types/reminder-types';

/** Permission is a platform action independent of the preferences draft. */
export class SettingsPermission {
  private readonly button = document.createElement('button');
  private readonly status = document.createElement('span');
  private readonly description = document.createElement('div');
  private current?: ReturnType<ReminderControls['getPermission']>;

  constructor(
    section: HTMLElement,
    private notificationService: ReminderControls
  ) {
    section.classList.add('notification-permission-card');
    const row = document.createElement('div');
    row.className = 'notification-permission-status';
    this.button.type = 'button';
    this.button.className = 'settings-btn settings-btn-secondary permission-request-btn';
    this.description.className = 'settings-description';
    row.append(this.status);
    section.append(row, this.description);
  }

  /** Keep the same button locked even when an async permission request finishes. */
  update(disabled: boolean) {
    this.button.disabled = disabled;
    if (this.current !== this.notificationService.getPermission()) this.translate();
  }

  /** Refresh localized permission actions without replacing the surrounding form. */
  translate() {
    const permission = this.notificationService.getPermission();
    this.current = permission;
    const statusText = this.status;
    const requestButton = this.button;
    statusText.className = 'permission-status-text';
    requestButton.onclick = null;
    if (permission === 'granted') requestButton.remove();
    else statusText.after(requestButton);

    switch (permission) {
      case 'unavailable':
      case 'unknown':
        statusText.textContent = i18n.t(`settings.notificationPermission.permission.${permission}`);
        requestButton.textContent = i18n.t('settings.notificationPermission.permission.test');
        requestButton.onclick = () =>
          void this.notificationService
            .testNotification()
            .catch((error) => console.error('Test notification failed', error));
        break;
      case 'granted':
        statusText.textContent = i18n.t('settings.notificationPermission.permission.granted');
        statusText.className += ' permission-granted';
        break;
      case 'denied':
        statusText.textContent = i18n.t('settings.notificationPermission.permission.denied');
        statusText.className += ' permission-denied';
        requestButton.textContent = i18n.t(
          'settings.notificationPermission.permission.openSettings'
        );
        requestButton.onclick = () => this.openBrowserNotificationSettings();
        break;
      case 'default':
        statusText.textContent = i18n.t('settings.notificationPermission.permission.notRequested');
        statusText.className += ' permission-default';
        requestButton.textContent = i18n.t('settings.notificationPermission.permission.request');
        requestButton.onclick = () =>
          void this.requestNotificationPermission().catch((error) =>
            console.error('Notification permission request failed', error)
          );
        break;
    }

    this.description.textContent = i18n.t(
      permission === 'unknown' || permission === 'unavailable'
        ? 'settings.notificationPermission.permission.systemInstructions'
        : 'settings.notificationPermission.permission.description'
    );
  }

  private async requestNotificationPermission(): Promise<void> {
    if (!this.notificationService.requestPermission) return;
    const permission = await this.notificationService.requestPermission();

    // Refresh the notification section to update the status
    this.translate();

    if (permission === 'granted') {
      // Show a success message or test notification
      await this.notificationService.testNotification();
    }
  }

  private openBrowserNotificationSettings(): void {
    // Show instructions to user on how to enable notifications in browser settings
    alert(i18n.t('settings.notificationPermission.permission.browserInstructions'));
  }
}
