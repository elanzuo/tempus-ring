import { afterEach, describe, expect, it } from 'vitest';
import { createAnalogRenderer } from '../src/components/renderers/analog-renderer';
import { ThemeManager } from '../src/services/theme-manager';
import { TimerPhase, type RenderFrame } from '../src/types';

const themes = new ThemeManager();
const frame: RenderFrame = {
  progress: 0.25,
  timeText: '18:45',
  phase: TimerPhase.WORK,
  status: 'running',
};
const host = document.createElement('div');
afterEach(() => host.replaceChildren());

describe.each(themes.getThemeNames())('%s dial', (name) => {
  it('draws a full frame synchronously and handles resize while paused', () => {
    const renderer = createAnalogRenderer(host, name);
    renderer.render(frame);
    expect(host.childElementCount).toBe(1);
    expect(
      host.querySelector<HTMLElement>(`.${name}-hand`)?.style.getPropertyValue('--rotation')
    ).toBe('90deg');
    expect(
      host
        .querySelector<HTMLElement>(`.${name}-outer-ring`)
        ?.style.getPropertyValue('--progress-deg')
    ).toBe('90deg');
    host.style.width = '400px';
    const before = host.firstChild;
    renderer.render({ ...frame, status: 'paused', timeText: '12:30', progress: 0.5 });
    const hand = host.querySelector<HTMLElement>(`.${name}-hand`);
    expect(hand?.style.getPropertyValue('--rotation')).toBe('180deg');
    expect(host.firstChild).toBe(before);
    expect(hand?.dataset.animationState).toBe('paused');
    renderer.destroy();
  });
  it('draws one hundred marks without accumulating them across updates', () => {
    const renderer = createAnalogRenderer(host, name);
    renderer.render(frame);
    renderer.render({ ...frame, progress: 0.6 });
    expect(host.querySelectorAll('.dial-tick')).toHaveLength(100);
    expect(host.querySelectorAll('.dial-tick.major')).toHaveLength(10);
    expect(host.querySelectorAll('.dial-tick[data-half="light"]')).toHaveLength(50);
    expect(host.querySelectorAll('.dial-tick[data-half="dark"]')).toHaveLength(50);
    renderer.destroy();
  });
  it('cannot paint over a replacement after repeated disposal', () => {
    const renderer = createAnalogRenderer(host, name);
    renderer.destroy();
    expect(host.childElementCount).toBe(0);
    const replacement = document.createElement('span');
    host.append(replacement);
    renderer.render(frame);
    renderer.destroy();
    expect(host.firstChild).toBe(replacement);
  });
});
