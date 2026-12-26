import type { TimerFace } from '../components/timer-face';
import { i18n } from '../i18n';
import type { ThemeManager } from '../services/theme-manager';
import { RenderError } from '../types/renderer-types';
import {
  APPEARANCE_FIELDS,
  type Appearance,
  type AppearanceField,
  type AppearancePort,
  type AppearanceSelection,
  type AppearanceState,
} from '../types/settings-types';
import type { ThemeName } from '../types/theme-types';

type Themes = Pick<
  ThemeManager,
  'prepare' | 'getThemeDefinition' | 'activate' | 'announce' | 'getCurrentThemeName'
>;
type Dial = Pick<TimerFace, 'available' | 'prepare' | 'showDigital'>;
type Languages = Pick<typeof i18n, 'ensure' | 'activate' | 'announce' | 'getCurrentLocale'>;

/** Own the displayed appearance and the lifetimes of independent selections. */
export class AppearanceCoordinator implements AppearancePort {
  private pending: AbortController | undefined;
  private languageRequest: AbortController | undefined;
  private previews = new Map<AppearanceField, Promise<boolean>>();
  private closed = false;

  constructor(
    private readonly themes: Themes,
    private readonly face: Dial,
    private readonly languages: Languages = i18n
  ) {}

  /** Read committed resources, including a dial lost between two settings edits. */
  current(): Appearance {
    return Object.freeze({
      theme: this.themes.getCurrentThemeName(),
      language: this.languages.getCurrentLocale(),
      dial: this.face.available,
    });
  }

  /** Compare one committed frame with a draft or saved selection, including digital fallback. */
  inspect(selection: AppearanceSelection): AppearanceState {
    const current = this.current();
    return {
      current,
      pending: [...this.previews.keys()],
      unapplied: APPEARANCE_FIELDS.filter(
        (field) => current[field] !== selection[field] || (field === 'theme' && !current.dial)
      ),
    };
  }

  /** Keep the candidate private until the caller has saved the new theme. */
  async switchTheme(theme: ThemeName, save: () => Promise<void>) {
    await this.present(theme, { save });
  }

  private async present(
    name: ThemeName,
    {
      language,
      digital = false,
      save,
    }: {
      language?: string;
      digital?: boolean;
      save?: () => Promise<void>;
    } = {}
  ) {
    if (this.closed) throw new RenderError('Appearance coordinator closed');
    this.pending?.abort();
    const controller = new AbortController();
    this.pending = controller;
    const { signal } = controller;
    const before = this.current();
    const changeTheme = name !== before.theme || (!digital && !before.dial);
    const needsDial = changeTheme && !digital;
    let old: Appearance;
    try {
      if (language && language !== before.language) await this.languages.ensure(language, signal);
      if (needsDial) await this.themes.prepare(name, signal);
      signal.throwIfAborted();
      const swap = needsDial
        ? await this.face.prepare(this.themes.getThemeDefinition(name), signal)
        : undefined;
      signal.throwIfAborted();
      if (save) {
        await save();
        signal.throwIfAborted();
      }
      // A pending theme must not overwrite a language selected independently.
      old = this.current();
      const activate = () => this.activate(old, changeTheme ? name : undefined, language);
      if (swap) swap(activate);
      else this.keepOrRemoveDial(activate, digital);
    } finally {
      if (this.pending === controller) this.pending = undefined;
      controller.abort();
    }
    if (changeTheme) this.themes.announce(old.theme);
    if (language) this.languages.announce(old.language);
  }

  private keepOrRemoveDial(activate: () => void, digital: boolean) {
    if (!digital && !this.face.available) throw new RenderError('Clock unavailable');
    activate();
    if (digital) this.face.showDigital();
  }

  private activate(old: Appearance, theme: ThemeName | undefined, language: string | undefined) {
    const translate = language !== undefined && language !== old.language;
    if (translate) this.languages.activate(language);
    try {
      if (theme) this.themes.activate(theme);
    } catch (error) {
      if (translate) this.languages.activate(old.language);
      throw error;
    }
  }

  private async language(value: string) {
    this.languageRequest?.abort();
    const request = new AbortController();
    this.languageRequest = request;
    try {
      const from = this.languages.getCurrentLocale();
      if (from === value) return;
      await this.languages.ensure(value, request.signal);
      request.signal.throwIfAborted();
      this.languages.activate(value);
      this.languages.announce(from);
    } finally {
      if (this.languageRequest === request) this.languageRequest = undefined;
    }
  }

  /** Apply only the requested field. A healthy dial survives language changes. */
  async apply(field: AppearanceField, value: AppearanceSelection) {
    if (this.closed) throw new RenderError('Appearance coordinator closed');
    if (field === 'language') await this.language(value.language);
    else {
      await this.present(value.theme);
      if (!this.face.available) throw new RenderError('Dial lost during activation');
    }
  }

  /** Superseded requests release resources without reporting a user-visible failure. */
  preview(field: AppearanceField, value: AppearanceSelection, onFailure: (cause: unknown) => void) {
    if (field === 'theme') this.pending?.abort();
    else this.languageRequest?.abort();
    const task: Promise<boolean> = Promise.resolve().then(async () => {
      if (this.previews.get(field) !== task) return true;
      try {
        await this.apply(field, value);
        return true;
      } catch (cause) {
        if (this.previews.get(field) !== task) return true;
        onFailure(cause);
        return false;
      } finally {
        if (this.previews.get(field) === task) this.previews.delete(field);
      }
    });
    this.previews.set(field, task);
    return task;
  }

  /** Finish pending previews and repair edited fields only. Unedited fallbacks stay temporary. */
  async settle(draft: AppearanceSelection, saved: AppearanceSelection) {
    const results = await Promise.all(this.previews.values());
    if (this.closed || !results.every(Boolean)) return false;
    for (const field of this.inspect(draft).unapplied) {
      if (draft[field] !== saved[field]) await this.apply(field, draft);
    }
    return true;
  }

  /** Invalidate pending selections before restoring any part of the baseline. */
  private cancel() {
    this.previews.clear();
    this.pending?.abort();
    this.languageRequest?.abort();
  }

  /** Only explicit discard may replace an unrestorable baseline with a fallback. */
  async restore(baseline: Appearance, mode: 'cancel' | 'discard') {
    this.cancel();
    try {
      await this.present(baseline.theme, { language: baseline.language, digital: !baseline.dial });
      return;
    } catch (error) {
      if (mode === 'cancel') throw error;
      if (this.closed) return;
      console.error('Could not restore original appearance', error);
    }
    try {
      await this.language(baseline.language);
    } catch (error) {
      console.error('Could not restore original language', error);
    }
    if (this.closed) return;
    if (baseline.theme !== 'cloudlight') {
      try {
        await this.present('cloudlight');
        return;
      } catch (error) {
        console.error('Could not show the default dial', error);
      }
    }
    if (this.closed) return;
    try {
      await this.present('cloudlight', { digital: true });
    } catch (error) {
      console.error('Could not restore default styles', error);
      if (!this.closed) this.face.showDigital();
    }
  }

  /** Retain a working dial, otherwise try Cloudlight once before staying digital. */
  async fallback(failed: ThemeName) {
    // A healthy pending replacement wins. If it fails, the old dial still needs recovery.
    while (this.previews.has('theme')) await this.previews.get('theme');
    if (this.closed || this.pending || this.face.available || failed === 'cloudlight') return;
    try {
      await this.present('cloudlight');
    } catch (error) {
      if (!this.closed) console.error('Default clock unavailable', error);
    }
  }

  /** Stop all pending work before detaching the display. */
  destroy() {
    this.closed = true;
    this.cancel();
    this.pending = undefined;
  }
}
