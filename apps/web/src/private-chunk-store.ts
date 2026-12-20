// Device cache of encrypted vault chunks. Entries are ciphertext only (never
// plaintext); they are authenticated against the vault manifest on every read.
import type { Ciphertext } from '../../../packages/domain/src/private-vault';
import { singleStoreDatabase } from './indexed-db';

const db = singleStoreDatabase('back-on-track-vault-chunks', 'chunks');
const slot = (account: string, id: string) => `${account}/${id}`;

export async function readVaultChunks(account: string, ids: readonly string[]) {
  const database = await db();
  const found = new Map<string, Ciphertext>();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('chunks');
    const store = transaction.objectStore('chunks');
    for (const id of new Set(ids)) {
      const request = store.get(slot(account, id));
      request.onsuccess = () => {
        if (request.result !== undefined)
          found.set(id, request.result as Ciphertext);
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  return found;
}

export async function writeVaultChunks(
  account: string,
  chunks: readonly { id: string; payload: Ciphertext }[],
) {
  if (!chunks.length) return;
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('chunks', 'readwrite');
    const store = transaction.objectStore('chunks');
    for (const chunk of chunks)
      store.put(chunk.payload, slot(account, chunk.id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Encrypted local save failed.'));
  });
}

/** Removes this account's cached chunks that `keep` no longer references. */
export async function pruneVaultChunks(
  account: string,
  keep: ReadonlySet<string>,
) {
  const database = await db();
  const prefix = `${account}/`;
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('chunks', 'readwrite');
    const store = transaction.objectStore('chunks');
    const cursor = store.openKeyCursor(
      IDBKeyRange.bound(prefix, `${prefix}\uffff`),
    );
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) return;
      if (!keep.has(String(current.key).slice(prefix.length)))
        store.delete(current.key);
      current.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}
