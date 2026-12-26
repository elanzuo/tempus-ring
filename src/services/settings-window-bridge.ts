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
function windowLabel(id: number) {
  return `settings-${id}`;
}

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
  openWindow(id: number, theme: ThemeName, language: string, focusOnly: boolean): Promise<void>;
  closeWindow(id: number): Promise<void>;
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
    openWindow: (id, theme, language, focusOnly) =>
      invoke<void>('open_settings_window', { id, theme, language, focusOnly }),
    closeWindow: (id) => invoke<void>('close_settings_window', { id }),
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
  private nextId = 0;
  private activeId: number | null = null;
  private pendingClose = false;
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
      this.transport.listen<number>(SETTINGS_EVENTS.READY, (id) => {
        if (this.latest && id === this.activeId) void this.emitState(this.latest);
      }),
      this.transport.listen<{ id: number; action: SettingsWindowAction }>(
        SETTINGS_EVENTS.ACTION,
        ({ id, action }) => {
          if (id === this.activeId) void this.handleAction(action);
        }
      ),
      this.transport.listen<number>(SETTINGS_EVENTS.WINDOW_CLOSED, (id) => {
        if (id === this.activeId) this.windowLost();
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

  private windowLost() {
    this.activeId = null;
    // A restore already in progress is itself the close attempt.
    this.pendingClose = this.latest?.status !== 'restoring';
    this.finishPendingClose();
  }

  // Wait for save or retry to settle before asking the service to restore previews.
  private finishPendingClose() {
    const state = this.latest;
    if (
      !this.pendingClose ||
      this.destroyed ||
      !state?.draft ||
      state.busy ||
      state.retrying.length
    )
      return;
    this.pendingClose = false;
    void this.config.settings.cancel();
  }

  /** Treat the tray and the main window shortcut as the same request. */
  requestOpen() {
    if (this.destroyed) return;
    if (this.latest?.draft) this.showWindow();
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
    if (!snapshot.draft) {
      this.pendingClose = false;
      const id = this.activeId;
      this.activeId = null;
      if (id !== null) {
        this.transition = this.transition
          .then(() => this.transport.closeWindow(id))
          .catch((error) => console.error('Failed to close settings window', error));
      }
    } else if (this.pendingClose) {
      // canDiscard survives retries and failed saves until the draft is closed.
      this.finishPendingClose();
    } else if (!wasOpen || (snapshot.canDiscard && !snapshot.busy && this.activeId === null)) {
      this.showWindow();
    }
  }

  private showWindow() {
    this.pendingClose = false;
    const focusing = this.activeId !== null;
    const id = this.activeId ?? ++this.nextId;
    this.activeId = id;
    this.transition = this.transition.then(async () => {
      await this.ready;
      if (this.destroyed || this.activeId !== id || !this.latest?.draft) return;
      const { theme, language } = this.latest.appearance;
      try {
        await this.transport.openWindow(id, theme, language, focusing);
        if (this.activeId === id && this.latest.draft) await this.emitState(this.latest);
      } catch (error) {
        console.error('Failed to open settings window', error);
        if (!focusing) await this.recoverFailedOpen(id);
      }
    });
  }

  private async recoverFailedOpen(id: number) {
    if (this.destroyed || this.activeId !== id) return;
    if (!this.latest?.canDiscard) {
      this.windowLost();
      return;
    }
    // Restoration and reopening the recovery UI both failed. Exit without persisting.
    this.activeId = null;
    await this.config.settings.discard();
  }

  /** Push the latest SettingsService snapshot to the dedicated settings window. */
  private publish(snapshot: SettingsSnapshot): void {
    this.latest = snapshot;
    if (!this.destroyed && snapshot.status !== 'closed') {
      void this.emitState(snapshot);
    }
  }

  private async emitState(snapshot: SettingsSnapshot): Promise<void> {
    if (this.destroyed || this.activeId === null) return;
    const payload: SettingsWindowStatePayload = {
      snapshot: serializeSettingsSnapshot(snapshot),
      permission: this.config.notifications.getPermission(),
      sequence: ++this.sequence,
    };
    try {
      await this.transport.emitTo(windowLabel(this.activeId), SETTINGS_EVENTS.STATE, payload);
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
  id = Number(new URLSearchParams(window.location.search).get('id')),
  transport: WindowBridgeTransport = createTauriTransport(windowLabel(id))
): SettingsWindowClient {
  return {
    sendReady: () => transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.READY, id),
    sendAction: (action) =>
      transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.ACTION, { id, action }),
    onState: (handler) =>
      transport.listen<SettingsWindowStatePayload>(SETTINGS_EVENTS.STATE, handler),
  };
}
