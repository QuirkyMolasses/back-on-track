// Memories from before December 2026 were kept in one browser only. They are
// copied into the memory of the account (memory.ts) and stay where they are,
// so that nothing is lost should an older version return.
import { z } from 'zod';
import {
  memoryNote,
  memoryNoteSchema,
  type MemoryNote,
} from '../../../packages/domain/src/memory';
import { memoryPlaceSchema } from '../../../packages/domain/src/agent-scope';
import type { Ciphertext } from '../../../packages/domain/src/private-vault';
import { decryptVault } from '../../../packages/domain/src/vault-crypto';
import { assistantDatabase } from './assistant-store';
import type { PrivateVaultController } from './private-vault-controller';

const contentSchema = z.object({
  kind: z.string(),
  text: z.string().trim().min(1),
  savedAt: z.number(),
});
type StoredMemory = {
  account: string;
  scope: string;
  id: string;
  revision: number;
  payload: Ciphertext;
};
const rowKey = ({ scope, id, revision }: StoredMemory) =>
  `${scope}/${id}/${revision}`;

async function rowsOf(account: string) {
  const db = await assistantDatabase();
  return new Promise<StoredMemory[]>((resolve, reject) => {
    const request = db
      .transaction('agent-memory')
      .objectStore('agent-memory')
      .getAll(IDBKeyRange.bound([account], [account, []]));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const markOf = (account: string) => `back-on-track:copied-memory:${account}`;
const copied = (account: string) => {
  try {
    return new Set<string>(
      JSON.parse(localStorage.getItem(markOf(account)) ?? '[]'),
    );
  } catch {
    return new Set<string>();
  }
};

/** The first line is the title; the text keeps all of it. */
const titleOf = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= 160
    ? line
    : `${line.slice(0, 160).replace(/\s+\S*$/, '')} …`;
};

async function copy(
  vault: PrivateVaultController,
  key: CryptoKey,
  save: (notes: MemoryNote[]) => Promise<void>,
) {
  const { account } = vault;
  const done = copied(account);
  const rows = (await rowsOf(account)).filter((row) => !done.has(rowKey(row)));
  if (!rows.length) return;
  const entries = new Map<string, StoredMemory[]>();
  // Global first: a copy elsewhere with the same words is not needed.
  for (const row of rows.sort(
    (a, b) =>
      Number(b.scope === 'global') - Number(a.scope === 'global') ||
      b.revision - a.revision,
  )) {
    const entry = `${row.scope}/${row.id}`;
    entries.set(entry, [...(entries.get(entry) ?? []), row]);
  }
  const notes = new Map<string, MemoryNote>();
  for (const revisions of entries.values()) {
    const { id, scope } = revisions[0]!;
    const place = memoryPlaceSchema.safeParse(scope);
    if (!place.success) continue;
    const texts = await Promise.all(
      revisions.map(async (row) =>
        contentSchema.parse(
          await decryptVault(
            key,
            `assistant/${account}/memory/${row.scope}/${row.id}`,
            row.revision,
            row.payload,
          ),
        ),
      ),
    );
    const [newest, ...before] = texts.map(({ kind, text, savedAt }) => ({
      kind,
      title: titleOf(text),
      text,
      savedAt: new Date(savedAt).toISOString(),
    }));
    if (notes.get(id)?.text === newest!.text) continue;
    const { kind, ...content } = newest!;
    const note = memoryNote({
      // The same entry can be global and in a project.
      id: notes.has(id) ? crypto.randomUUID() : id,
      place: place.data,
      ...content,
      type: kind,
      versions: before
        .slice(0, 8)
        .map(({ title, text, savedAt }) => ({ title, text, savedAt })),
    });
    notes.set(note.id, memoryNoteSchema.parse(note));
  }
  await save([...notes.values()]);
  try {
    localStorage.setItem(
      markOf(account),
      JSON.stringify([...done, ...rows.map(rowKey)]),
    );
  } catch {
    // Copied again next time, onto the same notes.
  }
}

const copying = new WeakMap<PrivateVaultController, Promise<void>>();
/** Once per unlocked session; asked for again after a failure. */
export function copyOldMemory(
  vault: PrivateVaultController,
  key: CryptoKey,
  save: (notes: MemoryNote[]) => Promise<void>,
) {
  const running =
    copying.get(vault) ??
    copy(vault, key, save).catch(() => void copying.delete(vault));
  copying.set(vault, running);
  return running;
}
/** The first question waits until the old memories are there. */
export const oldMemoryCopied = (vault: PrivateVaultController) =>
  copying.get(vault) ?? Promise.resolve();

/** A deleted note is gone here too. */
export async function forgetOldMemory(account: string, id: string) {
  const db = await assistantDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('agent-memory', 'readwrite');
    const cursor = transaction
      .objectStore('agent-memory')
      .openCursor(IDBKeyRange.bound([account], [account, []]));
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      if ((row.value as StoredMemory).id === id) row.delete();
      row.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}
