// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { encryptAccountCaches } from '../apps/web/src/account-cache-migration';
import {
  readCachedText,
  writeCachedText,
} from '../apps/web/src/private-local-cache';
import {
  lockPrivateSession,
  registerPrivateSession,
} from '../apps/web/src/private-session';
import {
  createVaultKey,
  unlockVaultKey,
} from '../packages/domain/src/vault-crypto';

it('migrates account caches, requires unlock to read them and authenticates each storage slot', async () => {
  const account = crypto.randomUUID();
  const workspace = `back-on-track:v1:${account}`;
  const recovery = `${workspace}:recovery`;
  const pending = `bot:pending:${account}:closed-tab`;
  const secret = 'Offline plans and private notes';
  localStorage.setItem(workspace, secret);
  localStorage.setItem(recovery, secret + ' recovery');
  localStorage.setItem(pending, secret + ' pending');
  const password = 'Synthetic cache test password';
  const { header, key } = await createVaultKey(account, password);
  registerPrivateSession(account, key, async () => ({}));
  await encryptAccountCaches(account, key);
  for (const [slot, value] of [
    [workspace, secret],
    [recovery, secret + ' recovery'],
    [pending, secret + ' pending'],
  ]) {
    expect(localStorage.getItem(slot!)).not.toContain(secret);
    expect(await readCachedText(slot!, account)).toBe(value);
  }
  await writeCachedText(workspace, 'A saved update', account);
  expect(localStorage.getItem(workspace)).not.toContain('A saved update');
  lockPrivateSession(account);
  await expect(readCachedText(workspace, account)).rejects.toThrow(
    'Unlock your account',
  );
  await expect(
    writeCachedText(workspace, 'attempted downgrade', account),
  ).rejects.toThrow('Unlock your account');
  const restored = await unlockVaultKey(account, password, header);
  registerPrivateSession(account, restored, async () => ({}));
  expect(await readCachedText(workspace, account)).toBe('A saved update');
  localStorage.setItem(recovery, localStorage.getItem(workspace)!);
  await expect(readCachedText(recovery, account)).rejects.toThrow(
    'authenticated',
  );
  lockPrivateSession(account);
});
