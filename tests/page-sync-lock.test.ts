import { afterEach, expect, it, vi } from 'vitest';
import { locked } from '../apps/web/src/page-sync';

afterEach(() => vi.unstubAllGlobals());
/** A browser that gives up the first locks before their work begins. */
function browser(refused: number) {
  const request = vi.fn(async (...args: unknown[]) => {
    if (refused-- > 0) throw new Error('callback is no longer runnable');
    return (args.at(-1) as () => unknown)();
  });
  vi.stubGlobal('navigator', { locks: { request } });
  return request;
}

it('asks again for a lock the browser gave up, and runs the work once', async () => {
  const request = browser(2);
  const job = vi.fn(async () => 'done');
  expect(await locked('name', job)).toBe('done');
  expect(request).toHaveBeenCalledTimes(3);
  expect(job).toHaveBeenCalledTimes(1);
});

it('never repeats work that began, nor asks again after a stop', async () => {
  browser(0);
  const job = vi.fn(async () => {
    throw new Error('failed');
  });
  await expect(locked('name', job)).rejects.toThrow('failed');
  expect(job).toHaveBeenCalledTimes(1);
  const request = browser(9);
  await expect(locked('name', job, AbortSignal.abort())).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
