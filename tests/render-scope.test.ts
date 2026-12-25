import { afterEach, expect, it, vi } from 'vitest';
import { RenderScope } from '../src/components/renderers/render-scope';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('invalidates pending and late work even if another cleanup throws', () => {
  vi.useFakeTimers();
  const scope = new RenderScope();
  const cleanup = vi.fn();
  const callback = vi.fn();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  scope.timeout(callback, 100);
  scope.onDispose(cleanup);
  scope.onDispose(() => {
    throw new Error('failed');
  });
  scope.dispose();
  scope.dispose();
  scope.timeout(callback, 100);
  expect(vi.getTimerCount()).toBe(0);
  vi.runAllTimers();
  expect(callback).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledOnce();
});
