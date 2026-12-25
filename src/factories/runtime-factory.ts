import type { SettingsHost } from '../components/settings-panel';
import { type EditorElements, WebSettingsHost } from '../components/web-settings-host';
import { DesktopReminders } from '../services/desktop-reminders';
import { NotificationService } from '../services/notification-service';
import { desktopPreferences, PreferenceStore, webPreferences } from '../services/preference-store';
import { SettingsService } from '../services/settings-service';
import { MainSettingsWindowBridge } from '../services/settings-window-bridge';
import { TauriTimerService } from '../services/tauri-timer-service';
import { TIMER_FIELDS } from '../services/timer-config';
import { TimerController, TimerService } from '../services/timer-service';
import { createWebDriver } from '../services/web-timer';
import { type AppearancePort, SettingsError, type UserPreferences } from '../types/settings-types';
import type { TimerConfig, TimerControls } from '../types/timer-types';

interface Runtime {
  timer: TimerControls & Pick<TimerService, 'init'>;
  createSettingsHost(settings: SettingsService, elements: EditorElements): SettingsHost;
  createSettings(appearance: AppearancePort): SettingsService;
  destroy(): void;
}

function timerConfig(value: UserPreferences): TimerConfig {
  return {
    workDuration: value.workDuration,
    shortBreakDuration: value.shortBreakDuration,
    longBreakDuration: value.longBreakDuration,
    sessionsUntilLongBreak: value.sessionsUntilLongBreak,
    autoStartBreaks: value.autoStartBreaks,
    autoStartPomodoros: value.autoStartPomodoros,
  };
}

function webRuntime(): Runtime {
  const storage = new PreferenceStore(webPreferences);
  const timer = new TimerService(createWebDriver);
  const notifications = new NotificationService();
  timer.onComplete((event) => {
    void notifications
      .complete(event)
      .catch((error) => console.error('Browser reminder failed', error));
  });
  return {
    timer,
    createSettingsHost: (settings, elements) =>
      new WebSettingsHost(settings, elements, notifications),
    createSettings(appearance) {
      return new SettingsService({
        appearance,
        load: () => storage.loadPreferences(),
        async persist(value) {
          // Even a reminder-only edit or failed write must settle the previous period first.
          await timer.refresh();
          await storage.savePreferences(value);
        },
        async timer(value) {
          const config = timerConfig(value);
          const current = timer.getConfig();
          if (TIMER_FIELDS.some((key) => current[key] !== config[key]))
            await timer.updateConfig(config);
        },
        notifications(value) {
          if (!notifications.configure(value))
            throw new SettingsError('apply', 'Audio unavailable');
        },
      });
    },
    destroy() {
      notifications.destroy();
      timer.destroy();
    },
  };
}

function desktopRuntime(): Runtime {
  const storage = new PreferenceStore(desktopPreferences);
  // Rust owns configuration and delivers reminders as part of the native commit.
  const timer = new TimerController((publish) => new TauriTimerService(publish));
  const notifications = new DesktopReminders();
  return {
    createSettingsHost: (settings) => new MainSettingsWindowBridge({ settings, notifications }),
    timer,
    createSettings(appearance) {
      const settings = new SettingsService({
        appearance,
        load: () => storage.loadPreferences(),
        persist: (value) => storage.savePreferences(value),
        async notifications(value, retry) {
          if (!(await notifications.configure(value, retry)))
            throw new SettingsError('apply', 'Audio unavailable');
        },
      });
      notifications.observe((failed) => settings.audioUnavailable(failed));
      return settings;
    },
    destroy() {
      notifications.destroy();
      timer.destroy();
    },
  };
}

/** Select the clock, preference store and reminder owner once for this window. */
export function createRuntime(): Runtime {
  return '__TAURI_INTERNALS__' in window ? desktopRuntime() : webRuntime();
}
