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
const TRAY_RETRY_DELAYS_MS = [250, 1_000, 4_000, 15_000, 30_000];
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
  | { type: 'testNotification' };

export interface WindowBridgeTransport {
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
    openWindow: (id, theme, language, focusOnly) =>
      invoke<void>('open_settings_window', { id, theme, language, focusOnly }),
    closeWindow: (id) => invoke<void>('close_settings_window', { id }),
    emitTo: (target, event, payload) => emitTo(target, event, payload),
    async listen<T>(event: string, handler: (payload: T) => void) {
      // Tauri can retain the callback when registration rejects without an unlisten handle.
      let forward: typeof handler | undefined = handler;
      try {
        const unlisten = await listen<T>(event, (message) => forward?.(message.payload), {
          target: listenLabel,
        });
        return () => {
          // Retire the handler before SDK cleanup can fail or deliver a late event.
          forward = undefined;
          return unlisten();
        };
      } catch (error) {
        forward = undefined;
        throw error;
      }
    },
  };
}

export interface MainSettingsBridgeConfig {
  settings: Pick<
    SettingsService,
    'beginEdit' | 'updateDraft' | 'save' | 'cancel' | 'retryApply' | 'discard'
  >;
  notifications: Pick<ReminderControls, 'getPermission' | 'testNotification'>;
  transport?: WindowBridgeTransport;
}

/** Bridge the main window's SettingsService to the dedicated desktop settings window. */
export class MainSettingsWindowBridge {
  private readonly transport: WindowBridgeTransport;
  private readonly unlisteners: UnlistenFn[] = [];
  private trayRetry: ReturnType<typeof setTimeout> | 'exhausted' | undefined;
  private ready: Promise<boolean> | undefined;
  private latest: SettingsSnapshot | null = null;
  private destroyed = false;
  private sequence = 0;
  private nextId = 0;
  private transition = Promise.resolve();
  private session: 'closed' | 'closing' | { id: number } = 'closed';

  private get activeId() {
    return typeof this.session === 'object' ? this.session.id : null;
  }

  constructor(private readonly config: MainSettingsBridgeConfig) {
    this.transport = config.transport ?? createTauriTransport(MAIN_WINDOW_LABEL);
    void this.listenForTrayOpen();
    this.ready = this.bindListeners();
  }

  // The tray must still be able to start a new edit after window listener setup fails.
  private async listenForTrayOpen(attempt = 0): Promise<void> {
    this.trayRetry = undefined;
    try {
      const stop = await this.transport.listen(SETTINGS_EVENTS.OPEN_REQUESTED, () =>
        this.requestOpen()
      );
      if (this.destroyed) await this.release([stop]);
      else this.unlisteners.push(stop);
    } catch (error) {
      console.error('Failed to listen for tray settings requests', error);
      if (this.destroyed) return;
      const delay = TRAY_RETRY_DELAYS_MS[attempt];
      this.trayRetry =
        delay === undefined
          ? 'exhausted'
          : setTimeout(() => void this.listenForTrayOpen(attempt + 1), delay);
    }
  }

  private async bindListeners(): Promise<boolean> {
    // Include synchronous registration errors in the same cleanup path.
    const listen = async <T>(event: string, handler: (payload: T) => void) =>
      this.transport.listen(event, handler);
    const registrations = await Promise.allSettled([
      listen<number>(SETTINGS_EVENTS.READY, (id) => {
        if (this.latest && id === this.activeId) void this.emitState(this.latest);
      }),
      listen<{ id: number; action: SettingsWindowAction }>(
        SETTINGS_EVENTS.ACTION,
        ({ id, action }) => {
          if (id === this.activeId) void this.handleAction(action);
        }
      ),
      listen<number>(SETTINGS_EVENTS.WINDOW_CLOSED, (id) => {
        if (id === this.activeId) this.windowLost();
      }),
    ]);

    const stops: UnlistenFn[] = [];
    for (const result of registrations) {
      if (result.status === 'fulfilled') stops.push(result.value);
      else console.error('Failed to bind settings window listener', result.reason);
    }
    if (this.destroyed || stops.length !== registrations.length) {
      await this.release(stops);
      this.ready = undefined;
      return false;
    }
    this.unlisteners.push(...stops);
    return true;
  }

  private async release(stops: UnlistenFn[]) {
    await Promise.all(
      stops.map(async (stop) => {
        try {
          await stop();
        } catch (error) {
          console.error('Failed to detach settings window listener', error);
        }
      })
    );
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
    }
  }

  private windowLost() {
    // A restore already in progress is itself the close attempt.
    this.session = this.latest?.status === 'restoring' ? 'closed' : 'closing';
    this.finishPendingClose();
  }

  // Wait for save or retry to settle before asking the service to restore previews.
  private finishPendingClose() {
    const state = this.latest;
    if (
      this.session !== 'closing' ||
      this.destroyed ||
      !state?.draft ||
      state.busy ||
      state.retrying.length
    )
      return;
    this.session = 'closed';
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
    if (this.destroyed) return;
    const wasOpen = !!this.latest?.draft;
    this.publish(snapshot);
    if (!snapshot.draft) {
      const id = this.activeId;
      this.session = 'closed';
      if (id !== null) {
        this.transition = this.transition
          .then(() => this.transport.closeWindow(id))
          .catch((error) => console.error('Failed to close settings window', error));
      }
    } else if (this.session === 'closing') {
      // canDiscard survives retries and failed saves until the draft is closed.
      this.finishPendingClose();
    } else if (!wasOpen || (snapshot.canDiscard && !snapshot.busy && this.activeId === null)) {
      this.showWindow();
    }
  }

  private showWindow() {
    const focusing = this.activeId !== null;
    const id = this.activeId ?? ++this.nextId;
    this.session = { id };
    this.transition = this.transition.then(() => this.open(id, focusing));
  }

  private async open(id: number, focusing: boolean) {
    if (this.destroyed || this.activeId !== id) return;
    if (this.trayRetry === 'exhausted') void this.listenForTrayOpen();
    this.ready ??= this.bindListeners();
    if (!(await this.ready)) return this.recoverFailedOpen(id);
    if (this.destroyed || this.activeId !== id || !this.latest?.draft) return;
    const { theme, language } = this.latest.appearance;
    try {
      await this.transport.openWindow(id, theme, language, focusing);
      if (this.activeId === id && this.latest.draft) await this.emitState(this.latest);
    } catch (error) {
      console.error('Failed to open settings window', error);
      if (!focusing) await this.recoverFailedOpen(id);
    }
  }

  private async recoverFailedOpen(id: number) {
    if (this.destroyed || this.activeId !== id) return;
    if (!this.latest?.canDiscard) {
      this.windowLost();
      return;
    }
    // Restoration and reopening the recovery UI both failed. Exit without persisting.
    this.session = 'closed';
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
    if (this.trayRetry !== 'exhausted') clearTimeout(this.trayRetry);
    void this.release(this.unlisteners.splice(0));
  }
}

export interface SettingsWindowClient {
  reveal(): Promise<void>;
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
    reveal: () => invoke<void>('reveal_settings_window'),
    sendReady: () => transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.READY, id),
    sendAction: (action) =>
      transport.emitTo(MAIN_WINDOW_LABEL, SETTINGS_EVENTS.ACTION, { id, action }),
    onState: (handler) =>
      transport.listen<SettingsWindowStatePayload>(SETTINGS_EVENTS.STATE, handler),
  };
}
