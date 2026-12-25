import { invoke } from '@tauri-apps/api/core';
import { SettingsError, type UserPreferences } from '../types/settings-types';
import { normalizePreferences } from './settings-validation';
import { validTimerConfig } from './timer-config';
import { reserveWrites } from './write-queue';

const PREFERENCES = 'tempus_ring_preferences';
const LEGACY_KEYS = { theme: 'tempus-ring-theme', language: 'tempus-ring-locale' } as const;

export interface PreferenceTransition {
  from: string | null;
  to: string;
  editToken: string | null;
}

interface ObservedPreferenceEvent {
  oldValue: string | null;
  newValue: string | null;
}

export interface PreferenceWatch {
  changed(mixedTransitions?: readonly PreferenceTransition[]): boolean;
  stop(): void;
}

export interface PreferenceBackend {
  readonly preferenceQueue: object;
  watchPreferences?(): PreferenceWatch;
  read(): Promise<unknown>;
  write(
    value: UserPreferences,
    kind?: 'preferences' | 'mixed'
  ): Promise<PreferenceTransition | undefined>;
}

// Earlier writes queued in this tab may legitimately change the snapshot before a later restore.
let lastLocalWrite: { raw: string } | undefined;
let fallbackEditSequence = 0;

function savedWebPreferences() {
  try {
    return localStorage.getItem(PREFERENCES);
  } catch (error) {
    throw new SettingsError('load', error);
  }
}

function extractEditToken(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const token = (parsed as Record<string, unknown>)._edit;
      return typeof token === 'string' ? token : null;
    }
  } catch {
    return null;
  }
  return null;
}

function nextEditToken() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${++fallbackEditSequence}-${Math.random().toString(36).slice(2)}`
  );
}

function matchesObservedEvents(
  history: readonly PreferenceTransition[],
  startIndex: number,
  events: readonly ObservedPreferenceEvent[]
): boolean {
  let eventIndex = 0;
  for (let i = startIndex; i < history.length && eventIndex < events.length; i++) {
    const candidate = history[i];
    const observed = events[eventIndex];
    if (
      candidate &&
      observed &&
      candidate.from === observed.oldValue &&
      candidate.to === observed.newValue
    ) {
      eventIndex++;
    }
  }
  return eventIndex === events.length;
}

function matchesMixedTransitions(
  start: string | null,
  current: string | null,
  editToken: string | null,
  events: readonly ObservedPreferenceEvent[],
  history: readonly PreferenceTransition[]
): boolean {
  if (events.length === 0 && current === start) return true;
  const last = history[history.length - 1];
  if (!last || last.to !== current || last.editToken !== editToken) return false;
  for (let k = history.length - 1; k >= 0; k--) {
    const step = history[k];
    const nextStep = history[k + 1];
    if (!step || step.editToken !== editToken || (nextStep && step.to !== nextStep.from)) break;
    if (step.from === start && matchesObservedEvents(history, k, events)) return true;
  }
  return false;
}

export const webPreferences: PreferenceBackend = {
  /**
   * Observe preference mutations synchronously before a mixed restore waits on local queues
   * or the cross-tab statistics lock.
   *
   * Same-tab writes queued ahead of this restore are recognized through the module-local
   * `lastLocalWrite` snapshot. Cross-tab mixed restores queued ahead in the statistics lock
   * preserve the stored `_edit` metadata token and are recognized via lock-ordered
   * `mixedTransitions`, whereas independent preference saves atomically rotate `_edit` inside
   * `tempus_ring_preferences` (even for same-value saves) and supersede this restore's settings.
   *
   * The caller owns the listener lifecycle and must invoke `stop()` in a `finally` block.
   *
   * Conservative boundaries: if the bounded mixed-restore history overflows, if a raw
   * `localStorage` edit bypasses `StorageService`, or if `storage` events report a clear,
   * `changed()` treats preferences as externally modified and skips overwriting settings.
   */
  watchPreferences() {
    const initial = savedWebPreferences();
    const storage = localStorage;
    const local = lastLocalWrite;
    let externalEdit = false;
    let externalCleared = false;
    const prefEvents: ObservedPreferenceEvent[] = [];
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== storage) return;
      if (event.key === null) externalCleared = true;
      else if (event.key === PREFERENCES) {
        if (extractEditToken(event.newValue) !== extractEditToken(event.oldValue)) {
          externalEdit = true;
        }
        prefEvents.push({ oldValue: event.oldValue, newValue: event.newValue });
      }
    };
    window.addEventListener('storage', onStorage);
    return {
      changed(mixedTransitions: readonly PreferenceTransition[] = []) {
        // Events catch raw changes that were reverted; the fresh read covers pending events.
        const expected = lastLocalWrite === local ? initial : (lastLocalWrite?.raw ?? null);
        const expectedEdit = extractEditToken(expected);
        const current = savedWebPreferences();
        const currentEdit = extractEditToken(current);
        if (externalCleared || externalEdit || currentEdit !== expectedEdit) return true;
        return !matchesMixedTransitions(
          expected,
          current,
          currentEdit,
          prefEvents,
          mixedTransitions
        );
      },
      stop: () => window.removeEventListener('storage', onStorage),
    };
  },
  preferenceQueue: {},
  async read() {
    return JSON.parse(localStorage.getItem(PREFERENCES) ?? '{}');
  },
  async write(value, kind = 'preferences') {
    const from = kind === 'mixed' ? localStorage.getItem(PREFERENCES) : null;
    const editToken = kind === 'preferences' ? nextEditToken() : extractEditToken(from);
    const payload = editToken ? { ...value, _edit: editToken } : value;
    const raw = JSON.stringify(payload);
    localStorage.setItem(PREFERENCES, raw);
    lastLocalWrite = { raw };
    if (kind === 'mixed' && from !== raw) return { from, to: raw, editToken };
    return undefined;
  },
};

export const desktopPreferences: PreferenceBackend = {
  preferenceQueue: {},
  read: () => invoke('load_preferences'),
  async write(preferences) {
    await invoke('save_preferences', { preferences });
    return undefined;
  },
};

export class PreferenceStore<B extends PreferenceBackend = PreferenceBackend> {
  constructor(protected readonly backend: B) {}

  /** Never acknowledge a native write through a different store. */
  async savePreferences(preferences: UserPreferences): Promise<void> {
    if (!validTimerConfig(preferences, 'saved')) throw new SettingsError('invalid');
    const snapshot = { ...preferences };
    await reserveWrites([this.backend.preferenceQueue], async () => {
      await this.writePreferences(snapshot);
    });
  }

  protected async writePreferences(
    preferences: UserPreferences,
    kind: 'preferences' | 'mixed' = 'preferences'
  ): Promise<PreferenceTransition | undefined> {
    let transition: PreferenceTransition | undefined;
    try {
      transition = (await this.backend.write(preferences, kind)) ?? undefined;
    } catch (error) {
      throw new SettingsError('save', error);
    }
    try {
      for (const key of Object.values(LEGACY_KEYS)) localStorage.removeItem(key);
    } catch (error) {
      console.warn('Preferences saved, legacy cleanup failed', error);
    }
    return transition;
  }

  /** Only missing fields may inherit the old independent appearance keys. */
  async loadPreferences(): Promise<UserPreferences> {
    try {
      const raw = await this.backend.read();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SettingsError('load');
      const fields: Record<string, unknown> = { ...raw };
      try {
        for (const [field, key] of Object.entries(LEGACY_KEYS)) {
          if (!(field in fields)) fields[field] = localStorage.getItem(key);
        }
      } catch (error) {
        console.warn('Legacy appearance settings unavailable', error);
      }
      return normalizePreferences(fields);
    } catch (error) {
      throw new SettingsError('load', error);
    }
  }
}
