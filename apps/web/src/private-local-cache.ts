import { z } from 'zod';
import { ciphertextSchema } from '../../../packages/domain/src/private-vault';
import {
  decryptVault,
  encryptVault,
} from '../../../packages/domain/src/vault-crypto';
import { privateLocalKey } from './private-session';

const envelope = z.object({
  format: z.literal('back-on-track/private-cache'),
  payload: ciphertextSchema,
});
const PREFIX = 'back-on-track/private-cache:';

export function requireLocalKey(account?: string) {
  const key = account ? privateLocalKey(account) : undefined;
  if (key === null)
    throw new Error('Unlock your account to access local content.');
  return key;
}

export function isEncryptedCache(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'format' in value &&
    value.format === 'back-on-track/private-cache'
  );
}

export async function encryptCache(
  account: string,
  slot: string,
  key: CryptoKey,
  value: unknown,
): Promise<z.infer<typeof envelope>> {
  return {
    format: 'back-on-track/private-cache',
    payload: await encryptVault(key, `cache/${account}/${slot}`, 1, value),
  };
}

export async function openCache(
  account: string,
  slot: string,
  key: CryptoKey | undefined,
  value: unknown,
) {
  if (!isEncryptedCache(value)) return value;
  if (!key) throw new Error('Unlock your account to access local content.');
  return decryptVault(
    key,
    `cache/${account}/${slot}`,
    1,
    envelope.parse(value).payload,
  );
}

export async function readCachedText(slot: string, account?: string) {
  const key = requireLocalKey(account);
  let value = localStorage.getItem(slot);
  if (account && key && value !== null && !value.startsWith(PREFIX)) {
    await migrateCachedText(account, slot, key);
    value = localStorage.getItem(slot);
  }
  if (!value?.startsWith(PREFIX)) return value;
  return z
    .string()
    .parse(
      await openCache(
        account ?? '',
        slot,
        key,
        JSON.parse(value.slice(PREFIX.length)),
      ),
    );
}

export async function writeCachedText(
  slot: string,
  value: string,
  account?: string,
) {
  const key = requireLocalKey(account);
  if (key && account) {
    const sealed = await encryptCache(account, slot, key, value);
    localStorage.setItem(slot, PREFIX + JSON.stringify(sealed));
  } else {
    if (localStorage.getItem(slot)?.startsWith(PREFIX))
      throw new Error('Unlock your account to save local content.');
    localStorage.setItem(slot, value);
  }
}

export async function migrateCachedText(
  account: string,
  slot: string,
  key: CryptoKey,
) {
  const value = localStorage.getItem(slot);
  if (value === null || value.startsWith(PREFIX)) return;
  const sealed = await encryptCache(account, slot, key, value);
  if (localStorage.getItem(slot) === value)
    localStorage.setItem(slot, PREFIX + JSON.stringify(sealed));
}

export async function readCachedRecord(
  database: IDBDatabase,
  key: string,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = database
      .transaction('accounts')
      .objectStore('accounts')
      .get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function writeCachedRecord(
  database: IDBDatabase,
  key: string,
  value: unknown,
  replaceOnly?: unknown,
) {
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('accounts', 'readwrite', {
      durability: 'strict',
    });
    const store = transaction.objectStore('accounts');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(
        transaction.error ?? new Error('Local content could not be saved.'),
      );
    if (replaceOnly === undefined) store.put(value, key);
    else {
      const current = store.get(key);
      current.onsuccess = () => {
        if (JSON.stringify(current.result) === JSON.stringify(replaceOnly))
          store.put(value, key);
      };
    }
  });
}

export async function migrateCachedRecord(
  database: IDBDatabase,
  id: string,
  account: string,
  slot: string,
  key: CryptoKey,
) {
  const legacy = await readCachedRecord(database, id);
  if (legacy === undefined || isEncryptedCache(legacy)) return;
  const value = await encryptCache(account, slot, key, legacy);
  await writeCachedRecord(database, id, value, legacy);
}
