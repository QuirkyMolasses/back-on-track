// Keeps an unlocked account content key on this device so a reload does not
// require the encryption password again. Only non-extractable CryptoKey objects
// are stored: IndexedDB keeps them as opaque browser handles, so neither page
// scripts nor storage inspection can read the raw key bytes, and the key never
// leaves the browser. Locking or signing out removes it.
import { singleStoreDatabase } from './indexed-db';

const db = singleStoreDatabase('back-on-track-device-keys', 'keys');
function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
) {
  return db().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        const transaction = database.transaction('keys', mode);
        const request = action(transaction.objectStore('keys'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('Device key storage failed'));
      }),
  );
}
export async function rememberDeviceKey(account: string, key: CryptoKey) {
  if (key.extractable || key.algorithm.name !== 'AES-GCM')
    throw new Error('Only non-extractable account keys can be kept.');
  await run('readwrite', (store) => store.put(key, account));
}
export async function readDeviceKey(account: string) {
  const value: unknown = await run('readonly', (store) => store.get(account));
  return value instanceof CryptoKey && !value.extractable ? value : null;
}
export async function forgetDeviceKey(account: string) {
  await run('readwrite', (store) => store.delete(account));
}
export async function forgetAllDeviceKeys() {
  await run('readwrite', (store) => store.clear());
}
