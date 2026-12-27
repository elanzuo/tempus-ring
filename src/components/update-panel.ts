import { openUrl } from '@tauri-apps/plugin-opener';
import { i18n } from '../i18n';
import { sendUpdate, type UpdateStatus, watchUpdates } from '../services/updates';

const repo = 'https://github.com/elanzuo/tempus-ring';
const actions = ['check', 'download', 'install', 'later'] as const;
const toggles = ['automatic', 'autoDownload'] as const;

/** Show the native updater independently of the timer settings draft. */
export class UpdatePanel {
  private state?: UpdateStatus;
  private locked = true;
  private wake?: number;
  private readonly get = <T extends HTMLElement = HTMLElement>(name: string) =>
    this.host.querySelector<T>(`[data-update="${name}"]`)!;
  constructor(
    private host: HTMLElement,
    private send = sendUpdate
  ) {
    host.innerHTML = `<strong>Tempus Ring <span class="about-version"></span></strong>
 <div role="status" data-update="status"></div>
 <progress max="100" data-update="progress" hidden></progress>
 <div data-update="notes" class="update-notes" hidden></div>
 <div class="update-buttons">${actions.map((id) => `<button type="button" class="settings-btn update-button" data-update="${id}" data-label="updates.${id}" hidden></button>`).join('')}</div>
 <div class="settings-description" data-update="last"></div>
 <div class="settings-row"><label class="settings-label" for="channel" data-label="updates.channel"></label>
 <select id="channel" class="settings-select" data-update="channel">
 <option value="preview" data-label="updates.preview"></option><option value="stable" data-label="updates.stable"></option></select></div>
 ${toggles.map((id) => `<div class="settings-row"><label for="update-${id}" class="settings-label" data-label="updates.${id}"></label><input type="checkbox" class="settings-checkbox-input" id="update-${id}" data-update="${id}"></div>`).join('')}
 <div class="settings-description" data-label="updates.immediate"></div>
 <div class="update-buttons"><button type="button" data-update="github">GitHub</button><button type="button" data-update="logs" data-label="updates.logs"></button></div>`;
    for (const id of actions) this.get(id).onclick = () => this.perform(this.send(id));
    for (const id of [...toggles, 'channel'] as const)
      this.get(id).onchange = () => {
        if (!this.state) return;
        const options = { ...this.state.options };
        if (id === 'channel') options.preview = this.get<HTMLSelectElement>(id).value === 'preview';
        else options[id] = this.get<HTMLInputElement>(id).checked;
        this.perform(this.send({ configure: options }));
      };
    this.get('github').onclick = () => this.perform(openUrl(repo));
    this.get('logs').onclick = () => this.perform(openUrl(`${repo}/releases`));
  }
  /** Subscribe once for the lifetime of the dedicated settings window. */
  connect() {
    this.perform(watchUpdates((state) => this.render(state)));
  }
  private perform(job: Promise<void>) {
    job.catch((error) => {
      console.error('Update request failed', error);
      this.translate();
      if (!['busy', 'failed', 'downloadFailed', 'installFailed'].includes(this.state?.phase ?? ''))
        this.get('status').textContent = i18n.t('updates.failed');
    });
  }
  /** Avoid losing unsaved settings on relaunch. */
  lock(value: boolean) {
    this.locked = value;
    this.translate();
  }
  /** Retain the status when the user switches language. */
  translate() {
    if (this.state) this.render(this.state);
  }
  private renderStatus(state: UpdateStatus, install: boolean) {
    const { phase, version, percent, options } = state;
    const retry = state.retry;
    const remaining = retry ? retry.at * 1000 - Date.now() : 0;
    const limited = !!retry?.limited && remaining > 0;
    window.clearTimeout(this.wake);
    if (limited && state.checkError === 'limited') {
      this.wake = window.setTimeout(() => this.translate(), Math.min(remaining, 60000));
    }
    this.get<HTMLButtonElement>('check').disabled = limited && state.checkError === 'limited';
    const error = state.checkError === 'limited' && !limited ? undefined : state.checkError;
    const label = phase === 'silentDownload' ? 'available' : phase;
    const time = retry ? new Date(retry.at * 1000).toLocaleTimeString(i18n.getCurrentLocale()) : '';
    const message = error === 'limited' && options.automatic ? 'limitedAuto' : error;

    this.get('status').textContent = i18n.t(
      `updates.${message ?? (install && this.locked ? 'unsaved' : label)}`,
      { version, percent, time }
    );
  }
  /** Native events include untrusted release notes, which must remain plain text. */
  render(state: UpdateStatus) {
    this.state = state;
    const { phase, version, notes, percent, checked, options } = state;
    const occupied = ['checking', 'downloading', 'installing'].includes(phase);
    const install = ['ready', 'busy', 'installFailed', 'deferred'].includes(phase);
    const download = [
      'available',
      'downloadFailed',
      'downloadNetwork',
      'signature',
      'silentDownload',
    ].includes(phase);
    this.renderStatus(state, install);
    this.get('notes').textContent = notes;
    this.get('notes').hidden = !notes;
    this.get('last').textContent = checked
      ? i18n.t('updates.last', {
          date: new Date(checked * 1000).toLocaleString(i18n.getCurrentLocale()),
        })
      : '';
    const progress = this.get<HTMLProgressElement>('progress');
    progress.hidden = phase !== 'downloading';
    if (percent) progress.value = percent;
    else progress.removeAttribute('value');
    this.get('check').hidden = occupied;
    this.get('download').hidden = !download;
    this.get('install').hidden = !install;
    this.get<HTMLButtonElement>('install').disabled = this.locked;
    this.get('later').hidden = !install || phase === 'deferred';
    this.get<HTMLSelectElement>('channel').value = options.preview ? 'preview' : 'stable';
    for (const id of toggles) this.get<HTMLInputElement>(id).checked = options[id];
    for (const id of [...toggles, 'channel']) this.get<HTMLInputElement>(id).disabled = occupied;
    this.host
      .closest('form')
      ?.querySelector('[data-target="about"]')
      ?.classList.toggle(
        'update-dot',
        !!version && (phase === 'available' || (install && phase !== 'deferred'))
      );
  }
}
