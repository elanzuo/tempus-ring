import type { TimerConfig } from '../types/timer-types';

export const DEFAULT_TIMER_CONFIG: Readonly<TimerConfig> = Object.freeze({
  workDuration: 1500,
  shortBreakDuration: 300,
  longBreakDuration: 900,
  sessionsUntilLongBreak: 4,
  autoStartBreaks: false,
  autoStartPomodoros: false,
});

export const TIMER_FIELDS = Object.keys(DEFAULT_TIMER_CONFIG) as readonly (keyof TimerConfig)[];
export const MAX_SESSIONS = 10;
export const MAX_SAVED_SECONDS = 7200;
const MAX_CLOCK_SECONDS = 0xffffffff;
type Scope = 'saved' | 'clock';

/** Saved durations follow the editor limit. The clock accepts the Rust u32 range. */
export function validTimerField(key: keyof TimerConfig, value: unknown, scope: Scope): boolean {
  if (key === 'autoStartBreaks' || key === 'autoStartPomodoros') return typeof value === 'boolean';
  const maxSeconds = scope === 'saved' ? MAX_SAVED_SECONDS : MAX_CLOCK_SECONDS;
  const max = key === 'sessionsUntilLongBreak' ? MAX_SESSIONS : maxSeconds;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

/** Full commands and writes reject the whole configuration if a field is invalid. */
export function validTimerConfig(config: TimerConfig, scope: Scope): boolean {
  return TIMER_FIELDS.every((key) => validTimerField(key, config[key], scope));
}

/** Only partial service updates fall back field by field, before dispatch to the driver. */
export function mergeTimerConfig(base: TimerConfig, patch: Partial<TimerConfig>): TimerConfig {
  const next = { ...base };
  for (const key of TIMER_FIELDS) {
    const value = patch[key];
    if (validTimerField(key, value, 'clock')) Object.assign(next, { [key]: value });
  }
  return next;
}
