// Photos pasted into a chat: made smaller, then kept encrypted on this device,
// like the documents. Only the AI service that answers gets them.
import { PHOTOS } from '../../../packages/domain/src/photos';
import type { Ciphertext } from '../../../packages/domain/src/private-vault';
import {
  decryptVault,
  encryptVault,
} from '../../../packages/domain/src/vault-crypto';
import { singleStoreDatabase } from './indexed-db';

// Its name has it cleared with the rest on signing out (forget-device.ts).
const database = singleStoreDatabase('back-on-track-photos', 'photos');
const name = (account: string, id: string) => `${account}:${id}`;
const purpose = (account: string, id: string) => `photo/${account}/${id}`;
async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction('photos', mode);
    const request = action(transaction.objectStore('photos'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** As a JPEG no larger than a model looks at; this also drops its location. */
async function smaller(file: Blob) {
  const image = await createImageBitmap(file);
  try {
    for (let side: number = PHOTOS.side; side > 200; side /= 2) {
      const scale = Math.min(1, side / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d')!;
      // A JPEG has no transparency, which would turn black.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/jpeg', 0.85);
      if (url.length <= PHOTOS.chars) return url;
    }
    throw new Error('The photo is too large.');
  } finally {
    image.close();
  }
}

export async function savePhoto(account: string, key: CryptoKey, file: Blob) {
  const id = crypto.randomUUID();
  const url = await smaller(file);
  const content = await encryptVault(key, purpose(account, id), 1, url);
  await run('readwrite', (store) => store.put(content, name(account, id)));
  return id;
}
/** Its data URL; null when it was pasted on another device or is gone. */
export async function readPhoto(account: string, key: CryptoKey, id: string) {
  try {
    const content = (await run('readonly', (store) =>
      store.get(name(account, id)),
    )) as Ciphertext | undefined;
    return content
      ? ((await decryptVault(key, purpose(account, id), 1, content)) as string)
      : null;
  } catch {
    return null;
  }
}
export const forgetPhotos = (account: string, ids: string[]) =>
  Promise.all(
    ids.map((id) =>
      run('readwrite', (store) => store.delete(name(account, id))),
    ),
  );
