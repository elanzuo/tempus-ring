import { RenderError, type RenderFrame, type TimerRenderer } from '../../types/renderer-types';
import type { ThemeName } from '../../types/theme-types';

function element(name: string) {
  const node = document.createElement('div');
  node.className = name;
  return node;
}

/** Relative coordinates follow the actual inner dial, including its border. */
function ticks(name: ThemeName) {
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < 100; index++) {
    const type = index % 10 === 0 ? 'major' : 'minor';
    const tick = element(`dial-tick ${name}-tick ${type}`);
    tick.dataset.tickIndex = String(index);
    tick.dataset.tickType = type;
    tick.dataset.half = index < 50 ? 'light' : 'dark';
    const angle = index * 3.6;
    const radians = ((angle - 90) * Math.PI) / 180;
    tick.style.setProperty('--angle', `${angle}deg`);
    tick.style.setProperty('--x', String(Math.cos(radians)));
    tick.style.setProperty('--y', String(Math.sin(radians)));
    fragment.append(tick);
  }
  return fragment;
}

/** All three analog themes share one geometry. CSS owns colors and dimensions. */
export function createAnalogRenderer(container: HTMLElement, name: ThemeName): TimerRenderer {
  const ring = element(`${name}-outer-ring`);
  const face = element(`${name}-clock-face`);
  const hand = element(`${name}-hand`);
  const dot = element(`${name}-center-dot`);
  const marks = name === 'dawn-dusk' ? element('dawn-dusk-ticks') : face;
  face.append(hand, dot);
  if (marks !== face) face.append(marks);
  marks.append(ticks(name));
  ring.append(face);
  container.replaceChildren(ring);
  function applyEffects(progress: number, running: boolean) {
    if (name === 'cloudlight') {
      container.style.setProperty('--progress', String(progress));
      container.style.setProperty('--intensity', String(Math.min(1, progress * 1.2)));
      dot.dataset.progress = String(Math.round(progress * 100));
      dot.classList.toggle('animate-pulse-glow', running && progress > 0.9);
      hand.classList.toggle('timer-intensity-effects', progress > 0);
      hand.classList.toggle('animate-gpu', running);
    } else if (name === 'dawn-dusk') {
      const periods = ['dawn', 'day', 'dusk', 'night'];
      for (const [i, period] of periods.entries())
        container.classList.toggle(
          `progress-${period}`,
          i === Math.min(3, Math.floor(progress * 4))
        );
    }
  }
  let disposed = false;
  let previous: RenderFrame | undefined;
  return {
    render(frame) {
      if (disposed) return;
      if (!container.contains(hand)) throw new RenderError(`Missing ${name} hand`);
      const { progress, status } = frame;
      const running = status === 'running';
      const animate =
        running &&
        previous?.status === 'running' &&
        frame.phase === previous.phase &&
        progress >= previous.progress;
      const clamped = Math.max(0, Math.min(1, progress));
      const degrees = `${clamped * 360}deg`;
      hand.dataset.animationState = animate ? 'running' : 'paused';
      hand.style.setProperty('--rotation', degrees);
      ring.style.setProperty('--progress-deg', degrees);
      container.style.setProperty('--progress', String(clamped));
      container.dataset.timerState = running ? 'running' : 'paused';
      applyEffects(clamped, running);
      previous = frame;
    },
    // Tick geometry uses percentages of the live dial.
    destroy() {
      disposed = true;
      ring.remove();
    },
  };
}
