// Removes what this browser keeps for one account: encrypted copies, keys
// and settings. Other accounts and local work without an account stay.

const request = <T>(action: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    action.onsuccess = () => resolve(action.result);
    action.onerror = () => reject(action.error);
  });

function clearStorage(storage: Storage, account: string) {
  for (const key of Object.keys(storage))
    if (
      key.includes(account) ||
      // Belong to whoever was signed in last.
      key.startsWith('back-on-track:unsaved:') ||
      key === 'bot:push-device-id'
    )
      storage.removeItem(key);
}

/** Every record of these databases names its account in its key or in itself. */
async function clearDatabase(name: string, account: string) {
  const database = await request(indexedDB.open(name));
  try {
    for (const store of database.objectStoreNames) {
      const transaction = database.transaction(store, 'readwrite');
      const finished = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      const cursor = transaction.objectStore(store).openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        const value = row.value as { account?: unknown } | null;
        if (
          JSON.stringify(row.key).includes(account) ||
          value?.account === account
        )
          row.delete();
        row.continue();
      };
      await finished;
    }
  } finally {
    database.close();
  }
}

export async function forgetAccountOnDevice(account: string) {
  clearStorage(localStorage, account);
  clearStorage(sessionStorage, account);
  const databases = await indexedDB.databases();
  await Promise.all(
    databases.flatMap(({ name }) =>
      name?.startsWith('back-on-track-') ? [clearDatabase(name, account)] : [],
    ),
  );
  const registration = await navigator.serviceWorker?.getRegistration();
  const push = await registration?.pushManager?.getSubscription();
  await push?.unsubscribe();
}
