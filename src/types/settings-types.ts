import type { ThemeName } from './theme-types';
import type { TimerConfig } from './timer-types';

export interface UserPreferences extends TimerConfig {
  theme: ThemeName;
  language: string;
  soundEnabled: boolean;
  notificationsEnabled: boolean;
  volume: number;
}

export type SettingsPatch = Partial<UserPreferences>;
export type SettingsIssue = 'load' | 'preview' | 'save' | 'apply' | 'invalid' | 'restore';
export class SettingsError extends Error {
  constructor(
    readonly code: SettingsIssue,
    readonly reason?: unknown
  ) {
    super(`Settings operation failed: ${code}`);
    this.name = 'SettingsError';
  }
}

export interface Appearance {
  readonly theme: ThemeName;
  readonly language: string;
  readonly dial: boolean;
}
export const APPEARANCE_FIELDS = ['language', 'theme'] as const;
export type AppearanceField = (typeof APPEARANCE_FIELDS)[number];
export type ApplicationPart = AppearanceField | 'timer' | 'notifications';
export interface SettingsSnapshot {
  readonly status: 'closed' | 'editing' | 'saving' | 'restoring';
  readonly saved: Readonly<UserPreferences>;
  readonly draft: Readonly<UserPreferences> | null;
  readonly dirty: boolean;
  readonly error: SettingsError | null;
  readonly appearance: Appearance;
  readonly failures: readonly ApplicationPart[];
  readonly retryable: readonly ApplicationPart[];
  readonly retrying: readonly ApplicationPart[];
  readonly busy: boolean;
  readonly previewing: boolean;
  readonly canDiscard: boolean;
}
export type SettingsListener = (snapshot: SettingsSnapshot) => void;

export type AppearanceSelection = Pick<Appearance, 'language' | 'theme'>;
export interface AppearanceState {
  readonly current: Appearance;
  readonly pending: readonly AppearanceField[];
  readonly unapplied: readonly AppearanceField[];
}
export interface AppearancePort {
  inspect(selection: AppearanceSelection): AppearanceState;
  switchTheme(theme: ThemeName, save: () => Promise<void>): Promise<void>;
  preview(
    field: AppearanceField,
    value: AppearanceSelection,
    failure: (cause: unknown) => void
  ): Promise<boolean>;
  settle(draft: AppearanceSelection, saved: AppearanceSelection): Promise<boolean>;
  restore(value: Appearance, mode: 'cancel' | 'discard'): Promise<void>;
  apply(field: AppearanceField, value: AppearanceSelection): Promise<void>;
  fallback(failed: ThemeName): Promise<void>;
  destroy(): void;
}

export interface SettingsDependencies {
  load(): Promise<UserPreferences>;
  persist(value: UserPreferences): Promise<void>;
  appearance: AppearancePort;
  timer?(value: UserPreferences): Promise<void>;
  notifications(value: UserPreferences, retry: boolean): void | Promise<void>;
}
