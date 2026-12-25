import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { ReminderControls, ReminderPermission } from '../types/reminder-types';
import {
  type Appearance,
  type ApplicationPart,
  SettingsError,
  type SettingsPatch,
  type SettingsSnapshot,
  type UserPreferences,
} from '../types/settings-types';
import type { ThemeName } from '../types/theme-types';
import type { SettingsService } from './settings-service';

export const MAIN_WINDOW_LABEL = 'main';
export const SETTINGS_WINDOW_LABEL = 'settings';

export const SETTINGS_EVENTS = {
  READY: 'settings:ready',
  STATE: 'settings:state',
  ACTION: 'settings:action',
  WINDOW_CLOSED: 'settings:window-closed',
  OPEN_REQUESTED: 'settings:open-requested',
} as const;

export interface SerializedSettingsSnapshot {
  status: SettingsSnapshot['status'];
  saved: UserPreferences;
  draft: UserPreferences | null;
  dirty: boolean;
  appearance: Appearance;
  previewing: boolean;
  failures: readonly ApplicationPart[];
  retryable: readonly ApplicationPart[];
  retrying: readonly ApplicationPart[];
  busy: boolean;
  errorCode: SettingsError['code'] | null;
  canDiscard: boolean;
}

export interface SettingsWindowStatePayload {
  snapshot: SerializedSettingsSnapshot;
  permission: ReminderPermission;
  sequence: number;
}

export type SettingsWindowAction =
  | { type: 'change'; patch: SettingsPatch }
  | { type: 'save' }
  | { type: 'cancel' }
  | { type: 'retry' }
  | { type: 'discard' }
  | { type: 'testNotification' }
  | { type: 'requestPermission' };

export interface WindowBridgeTransport {
  setTrayLanguage(language: string): Promise<void>;
  openWindow(theme?: ThemeName): Promise<void>;
  closeWindow(): Promise<void>;
  emitTo<T>(target: string, event: string, payload: T): Promise<void>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn>;
}

/** Convert a live settings snapshot into a JSON-safe payload for IPC. */
export function serializeSettingsSnapshot(snapshot: SettingsSnapshot): SerializedSettingsSnapshot {
  return {
    status: snapshot.status,
    saved: { ...snapshot.saved },
    draft: snapshot.draft ? { ...snapshot.draft } : null,
    dirty: snapshot.dirty,
    appearance: { ...snapshot.appearance },
    previewing: snapshot.previewing,
    failures: [...snapshot.failures],
    retryable: [...snapshot.retryable],
    retrying: [...snapshot.retrying],
    busy: snapshot.busy,
    errorCode: snapshot.error?.code ?? null,
    canDiscard: snapshot.canDiscard,
  };
}

/** Rehydrate an IPC settings payload back into a typed SettingsSnapshot. */
export function deserializeSettingsSnapshot(
  serialized: SerializedSettingsSnapshot
): SettingsSnapshot {
  return Object.freeze({
    status: serialized.status,
    saved: Object.freeze({ ...serialized.saved }),
    draft: serialized.draft ? Object.freeze({ ...serialized.draft }) : null,
    dirty: serialized.dirty,
    appearance: Object.freeze({ ...serialized.appearance }),
    previewing: serialized.previewing,
    failures: Object.freeze([...serialized.failures]),
    retryable: Object.freeze([...serialized.retryable]),
    retrying: Object.freeze([...serialized.retrying]),
    busy: serialized.busy,
    error: serialized.errorCode ? new SettingsError(serialized.errorCode) : null,
    canDiscard: serialized.canDiscard,
  });
}

/**
 * Bind `listen` explicitly to `listenLabel` (`AnyLabel`) so it matches Tauri v2
 * `emitTo(label, ...)` / `app.emit_to(label, ...)` targeted events.
 */
function createTauriTransport(listenLabel: string): WindowBridgeTransport {
  return {
    setTrayLanguage: (language) => invoke<void>('set_tray_language', { language }),
    openWindow: (theme) => invoke<void>('open_settings_window', { theme: theme ?? null }),
    closeWindow: () => invoke<void>('close_settings_window'),
    emitTo: (target, event, payload) => emitTo(target, event, payload),
    listen: (event, handler) =>
      listen(event, (message) => handler(message.payload as never), { target: listenLabel }),
  };
}

export interface MainSettingsBridgeConfig {
  settings: Pick<
    SettingsService,
    'beginEdit' | 'updateDraft' | 'save' | 'cancel' | 'retryApply' | 'discard'
  >;
  notifications: ReminderControls;
  transport?: WindowBridgeTransport;
}

/** Bridge the main window's SettingsService to the dedicated desktop settings window. */
export class MainSettingsWindowBridge {
  private readonly transport: WindowBridgeTransport;
  private readonly unlisteners: UnlistenFn[] = [];
  private readonly ready: Promise<void>;
  private latest: SettingsSnapshot | null = null;
  private destroyed = false;
  private sequence = 0;
  private trayUpdate = Promise.resolve();
  private trayLanguage: string | undefined;
  private transition = Promise.resolve();

  constructor(private readonly config: MainSettingsBridgeConfig) {
    this.transport = config.transport ?? createTauriTransport(MAIN_WINDOW_LABEL);
    this.ready = this.bindListeners().catch((error) => {
      console.error('Failed to bind main settings window listeners', error);
    });
  }

  private async bindListeners(): Promise<void> {
    const registrations = await Promise.all([
      this.transport.listen<null>(SETTINGS_EVENTS.READY, () => {
        if (this.latest) void this.emitState(this.latest);
      }),
      this.transport.listen<SettingsWindowAction>(SETTINGS_EVENTS.ACTION, (action) => {
        void this.handleAction(action);
      }),
      this.transport.listen<null>(SETTINGS_EVENTS.WINDOW_CLOSED, () => {
        void this.handleWindowClosed();
      }),
      this.transport.listen<null>(SETTINGS_EVENTS.OPEN_REQUESTED, () => {
        this.requestOpen();
      }),
    ]);

    if (this.destroyed) {
      for (const unlisten of registrations) unlisten();
      return;
    }
    this.unlisteners.push(...registrations);
  }

  private async handleAction(action: SettingsWindowAction): Promise<void> {
    if (this.destroyed) return;
    const { settings, notifications } = this.config;
    switch (action.type) {
      case 'change':
        await settings.updateDraft(action.patch);
        break;
      case 'save':
        await settings.save();
        break;
      case 'cancel':
        await settings.cancel();
        break;
      case 'retry':
        await settings.retryApply();
        break;
      case 'discard':
        await settings.discard();
        break;
      case 'testNotification':
        try {
          await notifications.testNotification();
        } catch (error) {
          console.error('Test notification failed from settings window', error);
        }
        if (this.latest) await this.emitState(this.latest);
        break;
      case 'requestPermission':
        try {
          const permission = await notifications.requestPermission?.();
          if (permission === 'granted') await notifications.testNotification();
        } catch (error) {
          console.error('Permission request failed from settings window', error);
        }
        if (this.latest) await this.emitState(this.latest);
        break;
    }
  }

  private async handleWindowClosed(): Promise<void> {
    if (this.destroyed || !this.latest) return;
    if (this.latest.status === 'editing' && !this.latest.busy && !this.latest.retrying.length) {
      await this.config.settings.cancel();
    }
  }

  /** Treat the tray and the main window shortcut as the same request. */
  requestOpen() {
    if (this.destroyed) return;
    if (this.latest?.draft) this.setWindowVisible(true);
    else this.config.settings.beginEdit();
  }

  /** Own native window transitions separately from state refreshes. */
  render(snapshot: SettingsSnapshot) {
    const wasOpen = !!this.latest?.draft;
    this.publish(snapshot);
    const { language } = snapshot.appearance;
    if (this.trayLanguage !== language) {
      this.trayLanguage = language;
      this.trayUpdate = this.trayUpdate
        .then(async () => {
          if (this.destroyed || this.trayLanguage !== language) return;
          await this.transport.setTrayLanguage(language);
        })
        .catch((error) => {
          if (this.trayLanguage === language) this.trayLanguage = undefined;
          console.error('Failed to localize tray', error);
        });
    }
    if (!!snapshot.draft !== wasOpen) this.setWindowVisible(!!snapshot.draft);
  }

  private setWindowVisible(visible: boolean) {
    // An in-flight open must finish before a subsequent close can destroy its window.
    this.transition = this.transition.then(async () => {
      if (this.destroyed || !!this.latest?.draft !== visible) return;
      if (visible) await this.open();
      else await this.close();
    });
  }

  /** Open or focus the dedicated settings window after listeners are registered. */
  async open(): Promise<void> {
    if (this.destroyed) return;
    try {
      await this.ready;
      if (this.destroyed) return;
      await this.transport.openWindow(this.latest?.appearance.theme);
      if (!this.destroyed && this.latest?.draft) await this.emitState(this.latest);
    } catch (error) {
      console.error('Failed to open settings window', error);
    }
  }

  /** Close the dedicated settings window after edits conclude. */
  async close(): Promise<void> {
    if (this.destroyed) return;
    try {
      await this.transport.closeWindow();
    } catch (error) {
      console.error('Failed to close settings window', error);
    }
  }

  /** Push the latest SettingsService snapshot to the dedicated settings window. */
  publish(snapshot: SettingsSnapshot): void {
    this.latest = snapshot;
    if (!this.destroyed && snapshot.status !== 'closed') {
      void this.emitState(snapshot);
    }
  }

  private async emitState(snapshot: SettingsSnapshot): Promise<void> {
    const payload: SettingsWindowStatePayload = {
      snapshot: serializeSettingsSnapshot(snapshot),
      permission: this.config.notifications.getPermission(),
      sequence: ++this.sequence,
    };
    try {
      await this.transport.emitTo(SETTINGS_WINDOW_LABEL, SETTINGS_EVENTS.STATE, payload);
    } catch (error) {
      // The settings window may still be booting; it will pull state via settings:ready.
      console.debug('Settings window state push deferred', error);
    }
  }

  /** Unsubscribe from all Tauri window events. */
  destroy(): void {
    this.destroyed = true;
    for (const unlisten of this.unlisteners) unlisten();
    this.unlisteners.length = 0;
  }
}

export interface SettingsWindowClient {
  sendReady(): Promise<void>;
  sendAction(action: SettingsWindowAction): Promise<void>;
  onState(handler: (payload: SettingsWindowStatePayload) => void): Promise<UnlistenFn>;
}

/** Create the IPC client used inside the dedicated desktop settings window. */
export function createSettingsWindowClient(
  transport: WindowBridgeTransport = createTauriTransport(SETTINGS_WINDOW_LABEL)
): SettingsWindowClient {
  return {
    sendReady: () => transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.READY, null),
    sendAction: (action) => transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.ACTION, action),
    onState: (handler) =>
      transport.listen<SettingsWindowStatePayload>(SETTINGS_EVENTS.STATE, handler),
  };
}
