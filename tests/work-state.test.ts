// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { pendingKeeper } from '../apps/web/src/pending-work';
import type { PrivateVaultController } from '../apps/web/src/private-vault-controller';
import {
  forgetOldStates,
  readWorkState,
  type WorkState,
} from '../apps/web/src/work-state';

const account = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const loop = (about: string) => ({ about }) as WorkState['loop'];
const newKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);

it('keeps the newest state of the work, encrypted, until it is over', async () => {
  const key = await newKey();
  const vault = {
    account,
    api: vi.fn(async () => ({})),
  } as unknown as PrivateVaultController;
  const first = { id, scope: 'personal' as const, question: 'Find jobs' };
  const read = async () =>
    (await readWorkState(key, account, id))?.loop.about ?? null;

  const keeper = pendingKeeper(vault, first, key);
  for (const about of ['one', 'two', 'Secret three'])
    keeper.keep(loop(about), []);
  await vi.waitFor(async () => expect(await read()).toBe('Secret three'));
  expect(await readWorkState(await newKey(), account, id)).toBeNull();
  // A lock or a closed tab leaves it.
  keeper.end(false);
  expect(await read()).toBe('Secret three');

  // Work that failed can be asked again and goes on there.
  pendingKeeper(vault, first, key).end(true, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await read()).toBe('Secret three');

  // Finished or stopped: gone, also when a step was just being written.
  const last = pendingKeeper(vault, first, key);
  last.keep(loop('four'), []);
  last.end(true);
  await vi.waitFor(async () => expect(await read()).toBeNull());

  const old = pendingKeeper(vault, first, key);
  old.keep(loop('five'), []);
  await vi.waitFor(async () => expect(await read()).toBe('five'));
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 864e5);
  expect(await read()).toBeNull();
  await forgetOldStates(account);
  later.mockRestore();
  expect(await read()).toBeNull();
});
