import { RenderError, type RenderFrame, type TimerRenderer } from '../types/renderer-types';
import type { ThemeDefinition, ThemeName } from '../types/theme-types';
import { hasLayout, waitForLayout } from './face-layout';
import { RenderScope } from './renderers/render-scope';

const RECOVERY_WINDOW_MS = 10_000;

interface Face {
  lastFrame?: RenderFrame;
  node: HTMLElement;
  renderer: TimerRenderer;
  scope: RenderScope;
  theme: ThemeDefinition;
}

/** Own a single visible dial and at most one inert candidate. */
export class TimerFace {
  private readonly lifetime = new RenderScope();
  private active: Face | undefined;
  private candidate: AbortController | undefined;
  private frame: RenderFrame | undefined;
  private destroyed = false;
  private suspended = false;
  private recoveryAt: number | undefined;
  private readonly observer: ResizeObserver;

  constructor(
    private readonly host: HTMLElement,
    private readonly createRenderer: (node: HTMLElement, name: ThemeName) => TimerRenderer,
    private readonly onFailure: (cause: unknown) => void
  ) {
    this.observer = new ResizeObserver(this.refresh);
    this.lifetime.onDispose(() => this.observer.disconnect());
    document.addEventListener('visibilitychange', this.refresh);
    this.lifetime.onDispose(() => document.removeEventListener('visibilitychange', this.refresh));
  }

  /** A failed first draw must not detach the current clock. */
  async prepare(theme: ThemeDefinition, signal: AbortSignal) {
    if (this.destroyed || signal.aborted) throw new RenderError('Inactive clock');
    this.candidate?.abort();
    const request = new AbortController();
    this.candidate = request;
    const scope = new RenderScope();
    const stage = document.createElement('div');
    stage.className = `timer-face-preview theme-${theme.name}`;
    stage.inert = true;
    stage.setAttribute('aria-hidden', 'true');
    for (const [key, value] of Object.entries(theme.cssVariables))
      stage.style.setProperty(key, value);
    const node = document.createElement('div');
    node.className = 'timer-container';
    stage.append(node);
    document.body.append(stage);
    const cancel = () => request.abort();
    const detach = () => {
      if (this.candidate === request) this.candidate = undefined;
      signal.removeEventListener('abort', cancel);
      request.signal.removeEventListener('abort', discard);
      stage.remove();
    };
    const discard = () => {
      detach();
      scope.dispose();
    };
    signal.addEventListener('abort', cancel, { once: true });
    request.signal.addEventListener('abort', discard, { once: true });
    try {
      await waitForLayout(node, request.signal);
      if (this.candidate !== request) throw new RenderError('Clock discarded during layout');
      const face = this.create(theme, node, scope);
      return (activate: () => void) => {
        if (this.candidate !== request) throw new RenderError('Clock discarded before commit');
        const old = this.active;
        try {
          this.draw(face);
          old?.node.removeAttribute('id');
          node.id = 'timer-renderer';
          this.host.replaceChildren(node);
          this.observer.observe(node);
          activate();
        } catch (error) {
          this.observer.unobserve(node);
          node.remove();
          if (old) {
            old.node.id = 'timer-renderer';
            this.host.replaceChildren(old.node);
          }
          discard();
          throw error;
        }
        detach();
        this.active = face;
        this.recoveryAt = undefined;
        this.suspended = false;
        old?.scope.dispose();
        this.refresh();
      };
    } catch (error) {
      discard();
      throw error;
    }
  }

  private create(theme: ThemeDefinition, node: HTMLElement, scope: RenderScope) {
    scope.onDispose(() => node.remove());
    scope.onDispose(() => this.observer.unobserve(node));
    const renderer = this.createRenderer(node, theme.name);
    scope.onDispose(() => renderer.destroy());
    const face = { node, renderer, scope, theme };
    this.draw(face);
    return face;
  }

  private draw(face: Face) {
    if (!this.frame) throw new RenderError('Missing timer snapshot');
    if (!this.suspended && face.lastFrame === this.frame) return;
    face.renderer.render(this.frame);
    face.lastFrame = this.frame;
  }

  /** Retain only the latest snapshot during suspension. */
  render(frame: RenderFrame) {
    this.frame = frame;
    if (!this.suspended) this.refresh();
  }

  private readonly refresh = () => {
    const face = this.active;
    if (!face) return;
    if (document.hidden || !hasLayout(face.node)) {
      this.suspended = true;
      face.node.dataset.suspended = '';
      return;
    }
    try {
      this.draw(face);
      // Flush the resumed position before enabling transitions again.
      if (this.suspended) face.node.getBoundingClientRect();
      delete face.node.dataset.suspended;
      this.suspended = false;
    } catch (error) {
      this.active = undefined;
      face.scope.dispose();
      console.error('Active clock drawing failed', error);
      if (this.recoveryAt !== undefined && performance.now() - this.recoveryAt < RECOVERY_WINDOW_MS)
        return this.onFailure(error);
      this.recoveryAt = performance.now();
      const scope = new RenderScope();
      try {
        const node = document.createElement('div');
        node.className = 'timer-container';
        node.id = 'timer-renderer';
        this.host.append(node);
        const next = this.create(face.theme, node, scope);
        this.observer.observe(node);
        this.active = next;
        this.suspended = false;
      } catch (cause) {
        scope.dispose();
        this.onFailure(cause);
      }
    }
  };

  /** Report the presence of a committed dial, independent of visibility. */
  get available() {
    return !!this.active;
  }

  /** Return to the digital display without tearing down the host. */
  showDigital() {
    this.active?.scope.dispose();
    this.active = undefined;
    this.recoveryAt = undefined;
  }

  /** Stop observers before tearing down the visible dial. */
  destroy() {
    this.destroyed = true;
    this.candidate?.abort();
    this.active?.scope.dispose();
    this.active = undefined;
    this.lifetime.dispose();
  }
}
