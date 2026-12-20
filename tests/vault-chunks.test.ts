import { expect, it } from 'vitest';
import { createVaultKey } from '../packages/domain/src/vault-crypto';
import {
  createChunkKey,
  openVaultChunks,
  openVaultManifest,
  sealVaultChunks,
} from '../packages/domain/src/vault-chunks';
import type { Ciphertext } from '../packages/domain/src/private-vault';

const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

// Varied text, like real notes and titles (highly repetitive text has few
// natural boundaries and is not representative).
function words(seed: number, count: number) {
  let state = seed * 2654435761;
  const out: string[] = [];
  for (let index = 0; index < count; index++) {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 1) >>> 0;
    out.push(state.toString(36));
  }
  return out.join(' ');
}

function database(rows: number) {
  return {
    version: 1,
    tables: {
      courses: Array.from({ length: rows }, (_, index) => ({
        id: `course-${index}`,
        name: `Private course ${index}`,
        notes: words(index + 1, 40),
      })),
    },
  };
}

async function setup() {
  const { key } = await createVaultKey(owner, 'a long encryption passphrase');
  return { key, chunkKey: createChunkKey() };
}

async function open(
  key: CryptoKey,
  account: string,
  revision: number,
  manifest: Ciphertext,
  chunks: Map<string, Ciphertext>,
) {
  const listed = await openVaultManifest(key, account, revision, manifest);
  return openVaultChunks(key, account, listed.chunkKey, listed.chunks, chunks);
}

it('round-trips the database and re-uploads only chunks around an edit', async () => {
  const { key, chunkKey } = await setup();
  const value = database(2000);
  const first = await sealVaultChunks(
    key,
    owner,
    4,
    value,
    chunkKey,
    new Set(),
  );
  expect(first.ids.length).toBeGreaterThan(10);
  const store = new Map(first.added.map((c) => [c.id, c.payload]));
  expect(await open(key, owner, 4, first.manifest, store)).toEqual(value);
  const serialized = JSON.stringify({ first, store: [...store] });
  expect(serialized).not.toContain('Private');

  const edited = structuredClone(value);
  edited.tables.courses[1000]!.name = 'Renamed course';
  const second = await sealVaultChunks(
    key,
    owner,
    5,
    edited,
    chunkKey,
    new Set(first.ids),
  );
  expect(second.added.length).toBeGreaterThan(0);
  expect(second.added.length).toBeLessThanOrEqual(3);
  for (const chunk of second.added) store.set(chunk.id, chunk.payload);
  expect(await open(key, owner, 5, second.manifest, store)).toEqual(edited);

  const appended = structuredClone(edited);
  appended.tables.courses.splice(10, 0, {
    id: 'inserted',
    name: 'Inserted early',
    notes: 'x',
  });
  const third = await sealVaultChunks(
    key,
    owner,
    6,
    appended,
    chunkKey,
    new Set(second.ids),
  );
  // Content-defined boundaries: an insertion does not shift every later chunk.
  expect(third.added.length).toBeLessThanOrEqual(3);
});

it('rejects swapped, altered, missing, rolled-back and cross-account chunks', async () => {
  const { key, chunkKey } = await setup();
  const sealed = await sealVaultChunks(
    key,
    owner,
    7,
    database(600),
    chunkKey,
    new Set(),
  );
  const store = new Map(sealed.added.map((c) => [c.id, c.payload]));
  const [a, b] = sealed.ids;

  const swapped = new Map(store);
  swapped.set(a!, store.get(b!)!);
  swapped.set(b!, store.get(a!)!);
  await expect(open(key, owner, 7, sealed.manifest, swapped)).rejects.toThrow(
    'authenticated',
  );

  const altered = new Map(store);
  const original = store.get(a!)!;
  altered.set(a!, {
    ...original,
    data: (original.data[0] === 'A' ? 'B' : 'A') + original.data.slice(1),
  });
  await expect(open(key, owner, 7, sealed.manifest, altered)).rejects.toThrow(
    'authenticated',
  );

  const missing = new Map(store);
  missing.delete(b!);
  await expect(open(key, owner, 7, sealed.manifest, missing)).rejects.toThrow(
    'incomplete',
  );

  await expect(open(key, owner, 6, sealed.manifest, store)).rejects.toThrow(
    'authenticated',
  );
  await expect(open(key, other, 7, sealed.manifest, store)).rejects.toThrow(
    'authenticated',
  );
});

it('derives different opaque chunk IDs for the same content under different chunk keys', async () => {
  const { key } = await setup();
  const value = database(300);
  const first = await sealVaultChunks(
    key,
    owner,
    1,
    value,
    createChunkKey(),
    new Set(),
  );
  const second = await sealVaultChunks(
    key,
    owner,
    1,
    value,
    createChunkKey(),
    new Set(),
  );
  expect(first.ids.some((id) => second.ids.includes(id))).toBe(false);
});
