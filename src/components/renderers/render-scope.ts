/** Own cancellable work for one lifetime, including callbacks already queued. */
export class RenderScope {
  private readonly cleanups = new Set<() => void>();
  private disposed = false;

  /** Late registrations must never outlive their owner. */
  onDispose(cleanup: () => void) {
    if (this.disposed) cleanup();
    else this.cleanups.add(cleanup);
  }

  /** Cancel the timer even if another cleanup fails. */
  timeout(run: () => void, delay: number) {
    if (this.disposed) return;
    const id = window.setTimeout(() => {
      if (this.cleanups.delete(cancel)) run();
    }, delay);
    const cancel = () => window.clearTimeout(id);
    this.onDispose(cancel);
    return () => {
      if (this.cleanups.delete(cancel)) cancel();
    };
  }

  /** Invalidate callbacks before running any user cleanup. */
  dispose() {
    this.disposed = true;
    const tasks = [...this.cleanups];
    this.cleanups.clear();
    for (const release of tasks.reverse()) {
      try {
        release();
      } catch (error) {
        console.error('Renderer cleanup failed', error);
      }
    }
  }
}
