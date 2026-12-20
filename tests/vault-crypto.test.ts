import { expect, it } from 'vitest';
import {
  createVaultKey,
  unlockVaultKey,
  encryptVault,
  decryptVault,
} from '../packages/domain/src/vault-crypto';
const owner = '00000000-0000-4000-8000-000000000001';
it('unlocks the same encrypted content on a fresh device using only the password and public key header', async () => {
  const first = await createVaultKey(owner, 'a long encryption passphrase');
  const value = {
    course: 'Private course',
    habits: ['Private habit'],
    fitness: { minutes: 29.5 },
  };
  const payload = await encryptVault(first.key, owner, 1, value);
  expect(JSON.stringify({ header: first.header, payload })).not.toContain(
    'Private',
  );
  expect(JSON.stringify(first.header)).not.toContain('passphrase');
  expect(first.key.extractable).toBe(false);
  const second = await unlockVaultKey(
    owner,
    'a long encryption passphrase',
    structuredClone(first.header),
  );
  expect(
    await decryptVault(second, owner, 1, structuredClone(payload)),
  ).toEqual(value);
  await expect(
    unlockVaultKey(owner, 'a different password', first.header),
  ).rejects.toThrow('incorrect');
  await expect(
    unlockVaultKey(
      'another-owner',
      'a long encryption passphrase',
      first.header,
    ),
  ).rejects.toThrow('incorrect');
  await expect(decryptVault(second, owner, 2, payload)).rejects.toThrow(
    'authenticated',
  );
  await expect(
    decryptVault(second, 'another-owner', 1, payload),
  ).rejects.toThrow('authenticated');
  const tampered = {
    ...payload,
    data: (payload.data[0] === 'A' ? 'B' : 'A') + payload.data.slice(1),
  };
  await expect(decryptVault(second, owner, 1, tampered)).rejects.toThrow(
    'authenticated',
  );
  const again = await encryptVault(first.key, owner, 1, value);
  expect(again.iv).not.toBe(payload.iv);
});
it('uses random salts and data keys rather than deriving identical ciphertext across accounts or setups', async () => {
  const a = await createVaultKey(owner, 'a long encryption passphrase');
  const b = await createVaultKey(owner, 'a long encryption passphrase');
  expect(a.header.salt).not.toBe(b.header.salt);
  const value = await encryptVault(a.key, owner, 1, { secret: true });
  await expect(decryptVault(b.key, owner, 1, value)).rejects.toThrow(
    'authenticated',
  );
});

it('uses a write-only public inbox key with account and message binding', async () => {
  const { createVaultInboxKeys, sealVaultInbox, openVaultInbox } =
    await import('../packages/domain/src/vault-crypto');
  const keys = await createVaultInboxKeys();
  expect(keys.publicKey).not.toHaveProperty('d');
  const id = crypto.randomUUID(),
    message = {
      path: '/api/integration/report',
      method: 'POST',
      body: { error: 'Private import diagnostic' },
    };
  const sealed = await sealVaultInbox(owner, id, keys.publicKey, message);
  expect(JSON.stringify(sealed)).not.toContain('Private import diagnostic');
  expect(await openVaultInbox(owner, sealed, keys.privateKey)).toEqual(message);
  await expect(
    openVaultInbox('another-account', sealed, keys.privateKey),
  ).rejects.toThrow();
  await expect(
    openVaultInbox(
      owner,
      { ...sealed, id: crypto.randomUUID() },
      keys.privateKey,
    ),
  ).rejects.toThrow();
  const changed = {
    ...sealed,
    payload: {
      ...sealed.payload,
      data:
        (sealed.payload.data[0] === 'A' ? 'B' : 'A') +
        sealed.payload.data.slice(1),
    },
  };
  await expect(
    openVaultInbox(owner, changed, keys.privateKey),
  ).rejects.toThrow();
});
it('changes the wrapping password without changing the content key and separates local journals from content', async () => {
  const { changeVaultPassword } =
    await import('../packages/domain/src/vault-crypto');
  const original = await createVaultKey(
    owner,
    'the original strong passphrase',
  );
  const data = await encryptVault(original.key, owner, 5, {
    private: 'retained',
  });
  const next = await changeVaultPassword(
    owner,
    'the original strong passphrase',
    'a different strong passphrase',
    original.header,
  );
  expect(next.salt).not.toBe(original.header.salt);
  await expect(
    unlockVaultKey(owner, 'the original strong passphrase', next),
  ).rejects.toThrow('incorrect');
  const key = await unlockVaultKey(
    owner,
    'a different strong passphrase',
    next,
  );
  expect(await decryptVault(key, owner, 5, data)).toEqual({
    private: 'retained',
  });
  const journal = await encryptVault(
    key,
    owner,
    5,
    { commands: [] },
    'journal',
  );
  await expect(decryptVault(key, owner, 5, journal)).rejects.toThrow(
    'authenticated',
  );
  expect(await decryptVault(key, owner, 5, journal, 'journal')).toEqual({
    commands: [],
  });
});
