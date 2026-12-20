import { z } from 'zod';
import { vaultSnapshotSchema } from '../../../packages/domain/src/private-vault';
import { singleStoreDatabase } from './indexed-db';
const cachedSchema = z.object({
  snapshot: vaultSnapshotSchema,
  journal: vaultSnapshotSchema.shape.payload,
});
export type CachedVault = z.infer<typeof cachedSchema>;
const db = singleStoreDatabase('back-on-track-private-vault', 'accounts');
export async function readCachedVault(
  account: string,
): Promise<CachedVault | null> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const r = database
      .transaction('accounts')
      .objectStore('accounts')
      .get(account);
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      try {
        resolve(r.result ? cachedSchema.parse(r.result) : null);
      } catch (e) {
        reject(e);
      }
    };
  });
}
export async function writeCachedVault(account: string, value: CachedVault) {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const t = database.transaction('accounts', 'readwrite');
    t.objectStore('accounts').put(cachedSchema.parse(value), account);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () =>
      reject(t.error ?? new Error('Encrypted local save failed'));
  });
}
