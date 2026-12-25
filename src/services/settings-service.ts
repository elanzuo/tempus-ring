import {
  type Appearance,
  type AppearancePort,
  type AppearanceSelection,
  type ApplicationPart,
  type SettingsDependencies,
  SettingsError,
  type SettingsListener,
  type SettingsPatch,
  type SettingsSnapshot,
  type UserPreferences,
} from '../types/settings-types';
import type { ThemeName } from '../types/theme-types';
import { defaults, equalSettings, normalizePreferences } from './settings-validation';
import { TIMER_FIELDS } from './timer-config';

const APPEARANCE = ['language', 'theme'] as const;
export const SETTINGS_GROUPS = {
  timer: TIMER_FIELDS,
  notifications: ['soundEnabled', 'notificationsEnabled', 'volume'],
  language: ['language'],
  theme: ['theme'],
} as const;
function differs(part: ApplicationPart, a: UserPreferences, b: UserPreferences) {
  return SETTINGS_GROUPS[part].some((key) => a[key] !== b[key]);
}

/** Keep edit lifetime independent of the application status of each saved preference. */
export class SettingsService {
  private readonly listeners = new Set<SettingsListener>();
  private readonly failures = new Set<ApplicationPart>();
  private saved = Object.freeze(defaults());
  private draft: Readonly<UserPreferences> | null = null;
  private status: SettingsSnapshot['status'] = 'closed';
  private busy = false;
  private reopen = false;
  private error: SettingsError | null = null;
  private canDiscard = false;
  private baseline: Appearance;
  private readonly appearance: AppearancePort;
  private accepted: AppearanceSelection;
  private retrying: ApplicationPart[] = [];
  private closed = false;
  private unreadable = false;

  constructor(private readonly deps: SettingsDependencies) {
    this.appearance = deps.appearance;
    this.baseline = this.appearance.current();
    this.accepted = { theme: this.saved.theme, language: this.saved.language };
  }

  /** Load without overwriting damaged records, then attempt every independent group. */
  async initialize() {
    this.busy = true;
    this.error = null;
    try {
      this.saved = Object.freeze(await this.deps.load());
      this.unreadable = false;
    } catch (reason) {
      this.saved = Object.freeze(defaults());
      this.unreadable = true;
      this.error = this.failure('load', reason);
    }
    if (this.closed) return;
    await this.applyParts(['notifications', 'timer', 'language', 'theme']);
    this.busy = false;
    this.publish();
  }

  private applyPart(part: ApplicationPart) {
    if (part === 'timer') return this.deps.timer?.(this.saved);
    if (part !== 'notifications') return this.appearance.apply(part, this.saved);
    const prefs = this.unreadable
      ? { ...this.saved, soundEnabled: false, notificationsEnabled: false }
      : this.saved;
    return this.deps.notifications(prefs, this.retrying.includes(part));
  }

  private async applyParts(parts: ApplicationPart[]) {
    await Promise.all(
      parts.map(async (part) => {
        try {
          await this.applyPart(part);
          this.failures.delete(part);
          if (this.draft && part === 'language')
            this.baseline = { ...this.baseline, language: this.saved.language };
          if (this.draft && part === 'theme')
            this.baseline = { ...this.baseline, theme: this.saved.theme, dial: true };
        } catch (reason) {
          if (this.closed) return;
          console.error('Saved setting failed', part, reason);
          this.failures.add(part);
          if (part === 'theme') await this.appearance.fallback(this.saved.theme);
        }
      })
    );
  }

  /** Device recovery never changes preferences or replays an old completion. */
  audioUnavailable(failed: boolean) {
    if (this.closed) return;
    if (failed) this.failures.add('notifications');
    else this.failures.delete('notifications');
    this.publish();
  }

  /** Exclude groups whose saved values would conflict with current edits. */
  private retryable() {
    const pending = this.appearance.previewing;
    return [...this.failures].filter((part) => {
      if ((part === 'theme' || part === 'language') && pending.includes(part)) return false;
      return !this.draft || !differs(part, this.draft, this.saved);
    });
  }

  /** Notification language always follows the last successful write. */
  getSaved() {
    return this.saved;
  }

  private snapshot(): SettingsSnapshot {
    return Object.freeze({
      status: this.status,
      saved: this.saved,
      draft: this.draft,
      dirty: !!this.draft && !equalSettings(this.draft, this.saved),
      appearance: this.appearance.current(),
      previewing: this.appearance.previewing.length > 0,
      failures: Object.freeze([...this.failures]),
      retryable: Object.freeze(this.retryable()),
      retrying: Object.freeze([...this.retrying]),
      busy: this.busy,
      error: this.error,
      canDiscard: this.canDiscard,
    });
  }

  /** Immediately replay the effective appearance and unresolved failures. */
  subscribe(listener: SettingsListener) {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private publish() {
    if (this.closed) return;
    const snapshot = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.error('Settings listener failed', error);
      }
    }
  }

  private failure(code: SettingsError['code'], reason: unknown) {
    console.error('Settings operation failed', code, reason);
    return new SettingsError(code, reason);
  }

  private close(error: SettingsError | null = null) {
    this.status = 'closed';
    this.draft = null;
    this.error = error;
    this.busy = false;
    this.canDiscard = false;
    this.publish();
    if (this.reopen) {
      this.reopen = false;
      this.beginEdit();
    }
  }

  private editError(error: SettingsError) {
    this.status = 'editing';
    this.busy = false;
    this.error = error;
    this.publish();
  }

  /** Preserve the visible baseline independently of the saved choices in the form. */
  beginEdit() {
    if (this.status === 'restoring') this.reopen = true;
    if (this.closed || this.status !== 'closed' || this.busy || this.retrying.length) return;
    this.baseline = this.appearance.current();
    this.accepted = { theme: this.saved.theme, language: this.saved.language };
    this.draft = Object.freeze({ ...this.saved });
    this.status = 'editing';
    if (this.error?.code !== 'load') this.error = null;
    this.publish();
  }

  /** Revert only a failed choice. Concurrent edits to other fields survive. */
  async updateDraft(patch: SettingsPatch) {
    if (this.closed || this.status !== 'editing' || !this.draft) return;
    const previous = this.draft;
    const next = Object.freeze({ ...previous, ...patch });
    if (this.retrying.some((part) => differs(part, next, previous))) return;
    this.draft = next;
    if (this.error?.code !== 'save' && !this.canDiscard) this.error = null;
    const selections = APPEARANCE.filter((field) => next[field] !== previous[field]);
    const jobs = selections.map(async (field) => {
      const ok = await this.appearance.preview(field, next, (cause) => {
        if (!this.draft) return;
        this.draft = Object.freeze({ ...this.draft, [field]: this.accepted[field] });
        this.error = this.failure('preview', cause);
      });
      if (
        ok &&
        this.draft?.[field] === next[field] &&
        this.appearance.current()[field] === next[field]
      ) {
        this.accepted = { ...this.accepted, [field]: next[field] };
      }
    });
    this.publish();
    if (!jobs.length) return;
    await Promise.all(jobs);
    if (this.status === 'editing') this.publish();
  }

  private async verify(draft: UserPreferences) {
    for (const field of APPEARANCE) {
      if (draft[field] === this.saved[field]) continue;
      const visible = this.appearance.current();
      if (visible[field] !== draft[field] || (field === 'theme' && !visible.dial)) {
        await this.appearance.apply(field, draft);
      }
    }
  }

  /** Wait for the latest selections, then write once. Unedited fallbacks stay temporary. */
  async save() {
    if (this.closed || !this.draft || this.status !== 'editing' || this.retrying.length) return;
    const draft = this.draft;
    if (!equalSettings(draft, normalizePreferences({ ...draft }))) {
      this.editError(new SettingsError('invalid'));
      return;
    }
    this.busy = true;
    this.status = 'saving';
    this.error = null;
    this.publish();
    try {
      if (!(await this.appearance.settle())) {
        this.editError(this.error ?? new SettingsError('preview'));
        return;
      }
      if (this.closed) return;
      await this.verify(draft);
    } catch (reason) {
      this.editError(this.failure('preview', reason));
      return;
    }
    if (this.closed) return;
    const previous = this.saved;
    if (!equalSettings(draft, previous)) {
      try {
        await this.deps.persist(draft);
      } catch (reason) {
        this.editError(this.failure('save', reason));
        return;
      }
      if (this.closed) return;
      this.saved = draft;
      const changed = (['notifications', 'timer'] as const).filter(
        (part) =>
          differs(part, draft, previous) ||
          (part === 'notifications' && (this.unreadable || draft.language !== previous.language))
      );
      this.unreadable = false;
      await this.applyParts(changed);
    }
    this.reconcile();
    this.close();
  }

  private reconcile() {
    const current = this.appearance.current();
    for (const field of APPEARANCE) {
      if (current[field] !== this.saved[field] || (field === 'theme' && !current.dial))
        this.failures.add(field);
      else this.failures.delete(field);
    }
  }

  /** Retry only failed groups and advance the baseline only for recovered fields. */
  async retryApply() {
    if (this.closed || this.busy || this.retrying.length) return;
    this.retrying = this.retryable();
    if (!this.retrying.length) return;
    this.publish();
    await this.applyParts(this.retrying);
    this.retrying = [];
    this.publish();
  }

  /** Cancel all previews before restoring the appearance visible when editing began. */
  async cancel() {
    if (this.closed || !this.draft || this.status !== 'editing' || this.retrying.length) return;
    this.busy = true;
    this.status = 'restoring';
    this.publish();
    try {
      await this.appearance.restore(this.baseline, 'cancel');
      this.reconcile();
      this.close();
    } catch (reason) {
      if (this.closed) return;
      this.reopen = false;
      const current = this.appearance.current();
      const selection = { theme: current.theme, language: current.language };
      for (const field of APPEARANCE) {
        if (
          this.failures.has(field) &&
          current[field] === this.baseline[field] &&
          this.accepted[field] === this.saved[field]
        ) {
          Object.assign(selection, { [field]: this.saved[field] });
        }
      }
      this.accepted = selection;
      this.draft = Object.freeze({ ...this.draft, ...selection });
      this.canDiscard = true;
      this.editError(this.failure('restore', reason));
    }
  }

  /** Offer an escape from persistent restore failure without saving the preview. */
  async discard() {
    if (this.closed || !this.canDiscard || this.status !== 'editing' || this.retrying.length)
      return;
    this.status = 'restoring';
    this.busy = true;
    this.publish();
    await this.appearance.restore(this.baseline, 'discard');
    this.reconcile();
    this.close();
  }

  /** A lost dial does not close the editor or overwrite a pending replacement. */
  async dialFailed(cause: unknown) {
    if (this.closed) return;
    console.error('Dial unavailable', cause);
    this.failures.add('theme');
    const current = this.appearance.current();
    if (!this.busy && !this.retrying.includes('theme')) {
      await this.appearance.fallback(current.theme);
    }
    if (!this.draft) this.reconcile();
    this.publish();
  }

  /** Keep the old appearance visible until the quick write succeeds. */
  async switchTheme(theme: ThemeName) {
    if (this.closed || this.status !== 'closed' || this.busy || this.retrying.length) return;
    this.busy = true;
    this.error = null;
    this.publish();
    const next = Object.freeze({ ...this.saved, theme });
    const changed = theme !== this.saved.theme;
    let failure: 'preview' | 'save' | undefined = 'preview';
    try {
      await this.appearance.switchTheme(theme, async () => {
        if (this.closed) return;
        if (changed) {
          failure = 'save';
          await this.deps.persist(next);
        }
        if (this.closed) return;
        this.saved = next;
        failure = undefined;
        if (changed && this.unreadable) {
          this.unreadable = false;
          await this.applyParts(['notifications']);
        }
      });
    } catch (error) {
      if (this.closed) return;
      if (failure) {
        this.close(this.failure(failure, error));
        return;
      }
      console.error('Quick theme commit failed', error);
    }
    if (this.closed) return;
    this.reconcile();
    this.close();
  }

  /** Stop late requests from publishing or initiating another write. */
  destroy() {
    this.closed = true;
    this.listeners.clear();
    this.appearance.destroy();
  }
}
