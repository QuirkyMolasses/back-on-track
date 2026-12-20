/**
 * Lazily opens a version-1 IndexedDB database with a single object store and
 * reuses the connection. A failed open is not cached, so a later call retries.
 */
export function singleStoreDatabase(name: string, store: string) {
  let opened: Promise<IDBDatabase> | undefined;
  return () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        opened = undefined;
        reject(request.error);
      };
    }));
}
