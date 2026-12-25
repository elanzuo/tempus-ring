import { RenderError } from '../types/renderer-types';
import { RenderScope } from './renderers/render-scope';

/** A settings window can occlude the main view while a new dial still has a usable box. */
export function hasLayout(node: HTMLElement) {
  if (!node.isConnected) return false;
  const { width, height } = node.getBoundingClientRect();
  return width > 0 && height > 0;
}

/** Only visible time counts against the layout deadline. */
export function waitForLayout(node: HTMLElement, signal: AbortSignal): Promise<void> {
  if (hasLayout(node) && !signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const scope = new RenderScope();
    let remaining = 2000;
    let started = 0;
    let stop: (() => void) | undefined;
    const fail = (reason: unknown) => {
      scope.dispose();
      reject(reason);
    };
    const abort = () => fail(new RenderError('Appearance discarded'));
    const pause = () => {
      if (!stop) return;
      remaining -= performance.now() - started;
      stop();
      stop = undefined;
    };
    const check = () => {
      if (signal.aborted) return abort();
      if (hasLayout(node)) {
        scope.dispose();
        resolve();
      } else if (document.hidden) {
        pause();
      } else if (!stop) {
        started = performance.now();
        stop = scope.timeout(() => fail(new RenderError('Clock layout timed out')), remaining);
      }
    };
    const observer = new ResizeObserver(check);
    observer.observe(node);
    signal.addEventListener('abort', abort);
    document.addEventListener('visibilitychange', check);
    scope.onDispose(() => observer.disconnect());
    scope.onDispose(() => signal.removeEventListener('abort', abort));
    scope.onDispose(() => document.removeEventListener('visibilitychange', check));
    check();
  });
}
