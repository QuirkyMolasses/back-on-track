import { expect, it, vi } from 'vitest';
// @ts-expect-error A plain script without types.
import { release, settle } from '../scripts/release.mjs';

const OLD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const PAGE = '<script src="/assets/index-a.js"></script>';

function world(options: { conclusion?: string; served?: string } = {}) {
  let live = OLD;
  let note: Record<string, unknown> | null = null;
  const calls: string[] = [];
  const run = (...parts: string[]) => {
    const call = parts.join(' ');
    calls.push(call);
    if (call.includes('branch --show-current')) return 'better';
    if (call.includes('rev-parse')) return 'abc';
    if (call.includes('rev-list')) return '0';
    if (call.includes('pr view')) return '{"number":7,"state":"OPEN"}';
    if (call.includes('deployments status'))
      return JSON.stringify({ versions: [{ version_id: live }] });
    if (call.includes('wrangler deploy ')) {
      live = NEW;
      return `Current Version ID: ${NEW}`;
    }
    if (call.includes('wrangler rollback')) live = parts[3]!;
    if (call.includes('run list'))
      return JSON.stringify([
        { status: 'completed', conclusion: options.conclusion, url: 'x' },
      ]);
    return '';
  };
  return {
    calls,
    live: () => live,
    someoneElse: () => (live = 'other'),
    use: {
      ...{ run, together: vi.fn(async () => {}), say: () => {} },
      wait: async () => {},
      file: (path: string) => (path.endsWith('.html') ? PAGE : 'code'),
      fetch: async (path: string) =>
        path === '/api/private-vault'
          ? new Response('', { status: 401 })
          : new Response(path === '/' ? PAGE : (options.served ?? 'code')),
      note: {
        read: () => note,
        write: (value: Record<string, unknown>) => (note = value),
        clear: () => (note = null),
      },
    },
  };
}

it('is live before GitHub is asked, and merged when that is green', async () => {
  const { use, calls, live } = world({ conclusion: 'success' });
  await release(use);
  expect(live()).toBe(NEW);
  expect(use.together).toHaveBeenCalledTimes(2);
  expect(calls.some((call) => call.includes('run list'))).toBe(false);
  expect(await settle(use)).toBe(true);
  expect(calls.at(-1)).toBe('gh pr merge 7 --merge --match-head-commit abc');
  expect(live()).toBe(NEW);
});

it('goes back to what was live when GitHub fails, also after a second try', async () => {
  const { use, calls, live } = world({ conclusion: 'failure' });
  await release(use);
  await release(use);
  expect(await settle(use)).toBe(false);
  expect(live()).toBe(OLD);
  // The pull request and its branch stay, to go on with.
  expect(calls.some((call) => /pr merge|delete/.test(call))).toBe(false);
});

it('goes back at once when the live site is not the build', async () => {
  const { use, live } = world({ served: 'something else' });
  await expect(release(use)).rejects.toThrow('Taken back');
  expect(live()).toBe(OLD);
  expect(use.note.read()).toBeNull();
});

it('never takes back what somebody else put live', async () => {
  const { use, live, someoneElse } = world({ conclusion: 'failure' });
  await release(use);
  someoneElse();
  await expect(settle(use)).rejects.toThrow('Not taken back');
  expect(live()).toBe('other');
});
