import { invoke } from '@tauri-apps/api/core';

/** Keep the native menu in step with effective language, including preview and rollback. */
export class TrayLanguage {
  private requested: string | undefined;
  private pending = Promise.resolve();
  private closed = false;

  constructor(
    private readonly apply = (language: string) => invoke<void>('set_tray_language', { language })
  ) {}

  /** Serialize native updates and skip superseded selections before they reach the tray. */
  update(language: string) {
    if (this.closed || language === this.requested) return;
    this.requested = language;
    this.pending = this.pending.then(async () => {
      if (this.closed || this.requested !== language) return;
      try {
        await this.apply(language);
      } catch (error) {
        if (this.requested === language) this.requested = undefined;
        console.error('Failed to localize tray', error);
      }
    });
  }

  /** Do not start queued native calls once this runtime has gone away. */
  destroy() {
    this.closed = true;
  }
}
