import { version as packageVersion } from '../../package.json';
import { i18n } from '../i18n';
import { SETTINGS_GROUPS } from '../services/settings-service';
import { MAX_SAVED_SECONDS, MAX_SESSIONS } from '../services/timer-config';
import type { ReminderControls } from '../types/reminder-types';
import type { SettingsPatch, SettingsSnapshot, UserPreferences } from '../types/settings-types';
import type { ThemeName } from '../types/theme-types';
import { renderIcons } from '../utils/icons';
import { SettingsPermission } from './settings-permission';
import { UpdatePanel } from './update-panel';

const NUMBERS = {
  'work-duration': 'workDuration',
  'short-break-duration': 'shortBreakDuration',
  'long-break-duration': 'longBreakDuration',
  'sessions-until-long-break': 'sessionsUntilLongBreak',
} as const;
const SWITCHES = {
  'auto-start-breaks': 'autoStartBreaks',
  'auto-start-pomodoros': 'autoStartPomodoros',
  'notifications-enabled': 'notificationsEnabled',
  'sound-enabled': 'soundEnabled',
} as const;

const SECTIONS = [
  { id: 'appearance', icon: 'brush' },
  { id: 'durations', icon: 'clock' },
  { id: 'autoStart', icon: 'play' },
  { id: 'notifications', icon: 'bell' },
  { id: 'about', icon: 'globe' },
] as const;

function section(id: string, icon: string, content: string) {
  return `<section class="settings-section" data-section="${id}">
    <h3 class="settings-section-title">
      <i data-lucide="${icon}" class="settings-section-icon"></i>
      <span data-label="settings.${id}"></span>
    </h3>
    <div class="settings-section-body">${content}</div>
  </section>`;
}

function select(id: string) {
  return `<div class="settings-row">
    <label for="${id}-select" class="settings-label"><span class="settings-label-text" data-label="settings.${id}"></span></label>
    <div class="settings-select-wrap">
      <select id="${id}-select" class="settings-select"></select>
    </div>
  </div>`;
}

function numberField([id, key]: [string, string]) {
  const rounds = key === 'sessionsUntilLongBreak';
  const input = `<input type="number" id="${id}" min="1" max="${rounds ? MAX_SESSIONS : MAX_SAVED_SECONDS / 60}" required class="settings-input settings-input--compact">`;
  if (rounds) {
    return `<div class="settings-row settings-row--with-description">
      <div class="settings-row-copy">
        <label for="${id}" class="settings-label"><span class="settings-label-text" data-label="settings.${key}"></span></label>
        <div class="settings-description" data-label="settings.descriptions.sessionsUntilLongBreak"></div>
      </div>
      <div class="settings-input-container">${input}</div>
    </div>`;
  }
  return `<div class="settings-row">
    <label for="${id}" class="settings-label"><span class="settings-label-text" data-label="settings.${key}"></span></label>
    <div class="settings-input-container">${input}<span class="settings-input-unit" data-label="settings.minutes"></span></div>
  </div>`;
}

function checkbox(id: keyof typeof SWITCHES) {
  const label =
    id === 'notifications-enabled' ? 'desktop' : id === 'sound-enabled' ? 'sound' : SWITCHES[id];
  return `<div class="settings-row settings-row--toggle">
    <div class="settings-row-copy">
      <label for="${id}" class="settings-checkbox-label" data-label="settings.${label}"></label>
      <div class="settings-description" data-label="settings.descriptions.${label}"></div>
    </div>
    <input id="${id}" type="checkbox" class="settings-checkbox-input">
  </div>`;
}

interface FormActions {
  change(patch: SettingsPatch): void;
  save(): void;
  retry(): void;
  discard(): void;
  cancel(): void;
}

/** Preserve exact stored seconds unless a user edits that particular minute input. */
export class SettingsForm {
  private state?: SettingsSnapshot;
  private readonly fields = new Map<keyof UserPreferences, HTMLInputElement | HTMLSelectElement>();
  private readonly close: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly save: HTMLButtonElement;
  private readonly retry: HTMLButtonElement;
  private readonly discard: HTMLButtonElement;
  private readonly navItems: HTMLButtonElement[];
  private readonly recovery: HTMLElement;
  private readonly status: HTMLElement;
  private readonly feedback: HTMLElement;
  private readonly content: HTMLElement;
  private readonly element = document.createElement('form');
  private updates?: UpdatePanel;
  private version = packageVersion;
  private permission: SettingsPermission;
  private theme: HTMLSelectElement;
  private language: HTMLSelectElement;

  constructor(themes: ThemeName[], notifications: ReminderControls, actions: FormActions) {
    const form = this.element;
    form.className = 'settings-form';
    const desktop = '__TAURI_INTERNALS__' in window;
    const navHtml = SECTIONS.filter((item) => desktop || item.id !== 'about')
      .map(
        ({ id }, index) =>
          `<button type="button" class="settings-nav-item${index === 0 ? ' is-active' : ''}" data-target="${id}" data-label="settings.${id}"></button>`
      )
      .join('');
    form.innerHTML = `
    <div class="settings-header">
      <h2 class="settings-title"><i data-lucide="settings" class="settings-section-icon"></i><span data-label="settings.title"></span></h2>
      <button type="button" class="settings-close-btn"><i data-lucide="x" class="w-5 h-5"></i></button>
    </div>
    <div class="settings-recovery" hidden>
      <div role="status"></div>
      <button type="button" class="settings-btn settings-reapply"></button>
    </div>
    <div class="settings-body">
      <nav class="settings-nav" aria-label="Settings sections">${navHtml}</nav>
      <div class="settings-content">
        ${section('appearance', 'brush', `${select('theme')}${select('language')}`)}
        ${section('durations', 'clock', Object.entries(NUMBERS).map(numberField).join(''))}
        ${section('autoStart', 'play', `${checkbox('auto-start-breaks')}${checkbox('auto-start-pomodoros')}`)}
        ${section('notifications', 'bell', `<div class="notification-permission-section"></div>${checkbox('notifications-enabled')}${checkbox('sound-enabled')}`)}
        ${desktop ? section('about', 'globe', '') : ''}
      </div>
    </div>
    <div class="settings-feedback" role="alert"></div>
    <button type="button" class="settings-btn settings-discard" hidden data-label="settings.feedback.discard"></button>
    <div class="settings-footer">
      <small class="settings-version"></small>
      <button type="button" class="settings-btn settings-btn-secondary"></button>
      <button type="submit" class="settings-btn settings-btn-primary"></button>
    </div>`;
    if (desktop) {
      this.updates = new UpdatePanel(
        form.querySelector<HTMLElement>('[data-section="about"] .settings-section-body')!
      );
      this.updates.connect();
    }
    this.close = form.querySelector<HTMLButtonElement>('.settings-close-btn')!;
    this.cancel = form.querySelector<HTMLButtonElement>(
      '.settings-footer .settings-btn-secondary'
    )!;
    this.save = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    this.retry = form.querySelector<HTMLButtonElement>('.settings-reapply')!;
    this.discard = form.querySelector<HTMLButtonElement>('.settings-discard')!;
    this.navItems = Array.from(form.querySelectorAll<HTMLButtonElement>('.settings-nav-item'));
    this.recovery = form.querySelector<HTMLElement>('.settings-recovery')!;
    this.status = this.recovery.querySelector<HTMLElement>('[role=status]')!;
    this.feedback = form.querySelector<HTMLElement>('.settings-feedback')!;
    this.content = form.querySelector<HTMLElement>('.settings-content')!;

    for (const navButton of this.navItems) {
      navButton.onclick = () => {
        const target = navButton.dataset.target;
        if (!target) return;
        this.highlightNav(target);
        const sectionEl = this.content.querySelector<HTMLElement>(`[data-section="${target}"]`);
        sectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    }

    form.onsubmit = (event) => {
      event.preventDefault();
      if (!this.save.disabled) actions.save();
    };
    this.close.onclick = this.cancel.onclick = () => actions.cancel();
    this.retry.onclick = () => actions.retry();
    this.discard.onclick = () => actions.discard();
    const { change } = actions;
    this.permission = new SettingsPermission(
      form.querySelector<HTMLElement>('.notification-permission-section')!,
      notifications
    );
    this.theme = form.querySelector<HTMLSelectElement>('#theme-select')!;
    this.language = form.querySelector<HTMLSelectElement>('#language-select')!;
    this.fields.set('theme', this.theme);
    this.fields.set('language', this.language);
    for (const name of themes) this.theme.add(new Option(name, name));
    for (const name of i18n.getSupportedLocales()) this.language.add(new Option(name, name));
    this.theme.onchange = () => change({ theme: this.theme.value as ThemeName });
    this.language.onchange = () => change({ language: this.language.value });
    for (const [id, key] of Object.entries(NUMBERS)) {
      const input = form.querySelector<HTMLInputElement>(`#${id}`)!;
      this.fields.set(key, input);
      input.oninput = () => {
        input.step = '1';
        input.min = '1';
        change({ [key]: input.valueAsNumber * (key === 'sessionsUntilLongBreak' ? 1 : 60) });
      };
    }
    for (const [id, key] of Object.entries(SWITCHES)) {
      const input = form.querySelector<HTMLInputElement>(`#${id}`)!;
      this.fields.set(key, input);
      input.onchange = () => change({ [key]: input.checked });
    }
  }

  private highlightNav(activeId: string) {
    for (const item of this.navItems) {
      item.classList.toggle('is-active', item.dataset.target === activeId);
    }
  }

  /** Mount without exposing the form's internal controls to the panel. */
  mount(host: HTMLElement) {
    host.append(this.element);
    renderIcons(this.element);
    this.translate();
  }

  /** Initialize only on opening so snapshot updates preserve incomplete edits. */
  render(state: SettingsSnapshot) {
    const { draft, busy, retrying } = state;
    const opening = !this.state?.draft;
    this.state = state;
    this.updates?.lock(state.dirty || state.busy || !!state.retrying.length || !draft);
    if (!draft) return;
    if (opening) {
      this.load(draft);
      this.translate();
    } else {
      this.languageOptions();
      this.updateActions(state);
    }
    this.theme.value = draft.theme;
    this.language.value = draft.language;
    const disabled = new Set(retrying.flatMap((part) => [...SETTINGS_GROUPS[part]]));
    for (const [key, field] of this.fields) field.disabled = busy || disabled.has(key);
    this.permission.update(busy || retrying.includes('notifications'));
  }

  private updateActions(state: SettingsSnapshot) {
    const { busy, retrying, canDiscard, retryable, error } = state;
    const locked = busy || retrying.length > 0;
    for (const button of [this.close, this.cancel, this.save, this.discard, ...this.navItems])
      button.disabled = locked;
    this.retry.disabled = locked || !retryable.length;
    this.retry.textContent = i18n.t(retrying.length ? 'common.loading' : 'settings.feedback.retry');
    this.cancel.textContent = i18n.t(
      canDiscard ? 'settings.feedback.restoreAgain' : 'common.cancel'
    );
    this.save.textContent = i18n.t(busy ? 'common.loading' : 'common.save');
    const notices = this.notices(state);
    this.recovery.hidden = !notices.length;
    if (!retryable.length && notices.length && !state.previewing)
      notices.push(i18n.t('settings.feedback.conflict'));
    this.status.textContent = notices.join('\n');
    this.feedback.textContent = error ? i18n.t(`settings.feedback.${error.code}`) : '';
    const reveal = this.discard.hidden && canDiscard;
    this.discard.hidden = !canDiscard;
    if (reveal) this.discard.scrollIntoView({ block: 'nearest' });
  }

  private notices({ appearance, saved, failures }: SettingsSnapshot) {
    return failures.map((part) => {
      if (part === 'theme')
        return i18n.t(appearance.dial ? 'settings.feedback.theme' : 'settings.feedback.digital', {
          saved: i18n.getThemeName(saved.theme),
          current: i18n.getThemeName(appearance.theme),
        });
      if (part === 'language')
        return i18n.t('settings.feedback.language', {
          saved: i18n.getLocaleName(saved.language),
          current: i18n.getLocaleName(appearance.language),
        });
      if (part === 'notifications') return i18n.t('settings.feedback.audio');
      return i18n.t(`settings.feedback.${part}`);
    });
  }

  private load(value: UserPreferences) {
    for (const key of Object.values(NUMBERS)) {
      const input = this.fields.get(key) as HTMLInputElement;
      const seconds = value[key];
      const minutes = key !== 'sessionsUntilLongBreak';
      input.value = String(minutes ? Number((seconds / 60).toFixed(3)) : seconds);
      input.step = minutes && seconds % 60 !== 0 ? 'any' : '1';
      input.min = minutes && seconds < 60 ? input.value : '1';
    }
    for (const key of Object.values(SWITCHES))
      (this.fields.get(key) as HTMLInputElement).checked = value[key];
  }

  /** Keep unavailable choices selectable to allow a fresh resource request. */
  private languageOptions() {
    const loaded = i18n.getAvailableLocales();
    for (const option of this.language.options) {
      const name = i18n.getLocaleName(option.value);
      option.textContent = loaded.includes(option.value)
        ? name
        : i18n.t('settings.feedback.unavailable', { name });
    }
  }

  /** The running desktop bundle can have a different version from the web build. */
  setVersion(version: string) {
    this.version = version;
    const about = this.element.querySelector('.about-version');
    if (about) about.textContent = `v${version}`;
    this.element.querySelector<HTMLElement>('.settings-version')!.textContent = i18n.t(
      'settings.appVersion',
      { version }
    );
  }

  /** Translate labels in place to preserve focus and draft values. */
  translate() {
    this.setVersion(this.version);
    for (const label of this.element.querySelectorAll<HTMLElement>('[data-label]'))
      label.textContent = i18n.t(label.dataset.label!);
    for (const option of this.theme.options) option.textContent = i18n.getThemeName(option.value);
    this.languageOptions();
    this.close.setAttribute('aria-label', i18n.t('common.close'));
    this.permission.translate();
    this.updates?.translate();
    if (this.state?.draft) {
      this.updateActions(this.state);
    } else {
      this.cancel.textContent = i18n.t('common.cancel');
      this.save.textContent = i18n.t('common.save');
      this.retry.textContent = i18n.t('settings.feedback.retry');
    }
  }
}
