// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { forgetAccountOnDevice } from '../apps/web/src/forget-device';
import { singleStoreDatabase } from '../apps/web/src/indexed-db';

const mine = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

it('removes one account from this browser and leaves the others', async () => {
  for (const id of [mine, other]) localStorage.setItem(`copy:${id}`, 'x');
  localStorage.setItem('back-on-track:theme', 'dark');
  sessionStorage.setItem(`view:${mine}`, 'x');
  const database = await singleStoreDatabase('back-on-track-test', 'rows')();
  const store = (mode: IDBTransactionMode) =>
    database.transaction('rows', mode).objectStore('rows');
  const write = store('readwrite');
  write.put('by key', mine);
  write.put('by part of the key', [mine, 'a']);
  write.put({ account: mine }, 'by content');
  write.put({ account: other }, other);
  await new Promise((resolve) => (write.transaction.oncomplete = resolve));

  await forgetAccountOnDevice(mine);

  const keys = await new Promise((resolve) => {
    const request = store('readonly').getAllKeys();
    request.onsuccess = () => resolve(request.result);
  });
  expect(keys).toEqual([other]);
  expect(Object.keys(localStorage).sort()).toEqual([
    'back-on-track:theme',
    `copy:${other}`,
  ]);
  expect(sessionStorage).toHaveLength(0);
});
