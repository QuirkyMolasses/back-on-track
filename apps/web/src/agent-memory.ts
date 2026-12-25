import { z } from 'zod';
import {
  agentMemoryKindSchema,
  agentMemoryProposalSchema,
  agentScopeSchema,
  memoryPlaceSchema,
  OTHER_MEMORY,
  type OtherMemory,
  type AgentMemoryMove,
  type AgentMemoryProposal,
  type MemoryPlace,
  type AgentScope,
  type AgentContext,
} from '../../../packages/domain/src/agent';
import type { Ciphertext } from '../../../packages/domain/src/private-vault';
import {
  decryptVault,
  encryptVault,
} from '../../../packages/domain/src/vault-crypto';
import { assistantDatabase } from './assistant-store';

const memoryContentSchema = z.strictObject({
  kind: agentMemoryKindSchema,
  text: z.string().trim().min(1).max(1_200),
  savedAt: z.number(),
});
type MemoryContent = z.infer<typeof memoryContentSchema>;
export type AgentMemory = MemoryContent & { id: string; revision: number };
type MemoryScope = MemoryPlace;
type StoredMemory = {
  account: string;
  scope: MemoryScope;
  id: string;
  revision: number;
  payload: Ciphertext;
};

const listeners = new Set<() => void>();
/** Calls `listener` whenever a memory was saved or moved in this tab. */
export function onAgentMemory(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const changed = () => {
  for (const listener of listeners) listener();
};

function memoryContext({
  account,
  scope,
  id,
}: Pick<StoredMemory, 'account' | 'scope' | 'id'>) {
  return `assistant/${account}/memory/${scope}/${id}`;
}

async function openMemory(
  key: CryptoKey,
  row: StoredMemory,
): Promise<AgentMemory> {
  const content = memoryContentSchema.parse(
    await decryptVault(key, memoryContext(row), row.revision, row.payload),
  );
  return { ...content, id: row.id, revision: row.revision };
}

export async function listAgentMemory(
  account: string,
  scope: MemoryScope,
  key: CryptoKey,
) {
  const db = await assistantDatabase();
  const rows = await new Promise<StoredMemory[]>((resolve, reject) => {
    const request = db
      .transaction('agent-memory')
      .objectStore('agent-memory')
      .index('scope')
      .getAll([account, scope]);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return (await Promise.all(rows.map((row) => openMemory(key, row)))).sort(
    (a, b) => b.revision - a.revision,
  );
}

export function latestAgentMemory(revisions: AgentMemory[]) {
  const latest = new Map<string, AgentMemory>();
  for (const entry of revisions) {
    if ((latest.get(entry.id)?.revision ?? 0) < entry.revision)
      latest.set(entry.id, entry);
  }
  return [...latest.values()].sort((a, b) => b.savedAt - a.savedAt);
}

async function readLatestMemory(
  account: string,
  scope: MemoryScope,
  id: string,
  key: CryptoKey,
) {
  const db = await assistantDatabase();
  const row = await new Promise<StoredMemory | undefined>((resolve, reject) => {
    const request = db
      .transaction('agent-memory')
      .objectStore('agent-memory')
      .index('entry')
      .openCursor([account, scope, id], 'prev');
    request.onsuccess = () => resolve(request.result?.value);
    request.onerror = () => reject(request.error);
  });
  return row ? openMemory(key, row) : undefined;
}

export async function approvedAgentMemory(
  account: string,
  scope: AgentScope,
  key: CryptoKey,
  selected: { global: AgentMemory[]; project: AgentMemory[] },
): Promise<{
  global: AgentContext['global']['memory'];
  project: AgentContext['project']['memory'];
}> {
  const projectScope = agentScopeSchema.parse(scope);
  const read = async (target: MemoryScope, entries: AgentMemory[]) =>
    Promise.all(
      entries.slice(0, 24).map(async (entry) => {
        const current = await readLatestMemory(account, target, entry.id, key);
        if (!current || current.revision !== entry.revision)
          throw new Error(
            'An approved memory changed. Refresh this project to review it.',
          );
        return current;
      }),
    );
  const [global, project] = await Promise.all([
    read('global', selected.global),
    read(projectScope, selected.project),
  ]);
  return {
    global: global.map(({ id, revision, kind, text }) => ({
      id,
      revision,
      kind,
      text,
    })),
    project: project.map(({ id, revision, kind, text }) => ({
      id,
      revision,
      kind,
      text,
    })),
  };
}

async function appendMemory(
  account: string,
  scope: MemoryScope,
  key: CryptoKey,
  id: string,
  expectedRevision: number,
  content: MemoryContent,
  signal: AbortSignal,
) {
  const revision = expectedRevision + 1;
  const payload = await encryptVault(
    key,
    memoryContext({ account, scope, id }),
    revision,
    memoryContentSchema.parse(content),
  );
  const db = await assistantDatabase();
  signal.throwIfAborted();
  return new Promise<AgentMemory>((resolve, reject) => {
    const transaction = db.transaction('agent-memory', 'readwrite', {
      durability: 'strict',
    });
    const store = transaction.objectStore('agent-memory');
    const cursor = store
      .index('entry')
      .openCursor([account, scope, id], 'prev');
    let failure: unknown;
    cursor.onsuccess = () => {
      try {
        signal.throwIfAborted();
        if ((cursor.result?.value.revision ?? 0) !== expectedRevision)
          throw new Error(
            'Memory changed while this proposal was open. Review the current revision.',
          );
        store.add({ account, scope, id, revision, payload }, [
          account,
          scope,
          id,
          revision,
        ]);
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.onabort = () =>
      reject(
        failure ??
          transaction.error ??
          new Error('Encrypted memory was not saved.'),
      );
    transaction.oncomplete = () => {
      resolve({ id, revision, ...content });
      changed();
    };
  });
}

export async function saveProjectMemory(
  account: string,
  scope: AgentScope,
  key: CryptoKey,
  raw: AgentMemoryProposal,
  signal: AbortSignal,
) {
  const proposal = agentMemoryProposalSchema.parse(raw);
  const project = proposal.to ?? agentScopeSchema.parse(scope);
  const prior =
    proposal.action === 'revise'
      ? await readLatestMemory(account, project, proposal.id, key)
      : undefined;
  if (
    proposal.action === 'revise' &&
    (prior?.revision !== proposal.revision || prior.text === proposal.text)
  )
    throw new Error('The correction does not match the active project memory.');
  return appendMemory(
    account,
    project,
    key,
    prior?.id ?? crypto.randomUUID(),
    prior?.revision ?? 0,
    {
      kind: proposal.action === 'create' ? proposal.kind : prior!.kind,
      text: proposal.text,
      savedAt: Date.now(),
    },
    signal,
  );
}

// Called only by the explicit confirmation action, never by the agent result handler.
export async function promoteProjectMemory(
  account: string,
  scope: AgentScope,
  key: CryptoKey,
  id: string,
  revision: number,
  signal: AbortSignal,
) {
  const selected = await readLatestMemory(
    account,
    agentScopeSchema.parse(scope),
    id,
    key,
  );
  if (!selected || selected.revision !== revision)
    throw new Error(
      'The project memory changed. Confirm promotion of its current revision.',
    );
  const global = await readLatestMemory(account, 'global', id, key);
  if (global?.text === selected.text && global.kind === selected.kind)
    return global;
  return appendMemory(
    account,
    'global',
    key,
    id,
    global?.revision ?? 0,
    {
      kind: selected.kind,
      text: selected.text,
      savedAt: Date.now(),
    },
    signal,
  );
}

const rowKey = ({ account, scope, id, revision }: StoredMemory) => [
  account,
  scope,
  id,
  revision,
];
/** What a move took away and added, still encrypted, to undo it exactly. */
export type MemoryUndo = { removed: StoredMemory[]; added: StoredMemory[] };

/**
 * Replaces rows of one entry in a single step. `expected` holds the newest
 * revision each place must still have, so nothing newer is ever lost.
 */
async function exchangeRows(
  account: string,
  id: string,
  { removed, added }: MemoryUndo,
  expected: [MemoryPlace, number][],
) {
  const db = await assistantDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('agent-memory', 'readwrite', {
      durability: 'strict',
    });
    const store = transaction.objectStore('agent-memory');
    let failure: unknown;
    let open = expected.length;
    for (const [scope, revision] of expected) {
      const cursor = store
        .index('entry')
        .openCursor([account, scope, id], 'prev');
      cursor.onsuccess = () => {
        if ((cursor.result?.value.revision ?? 0) !== revision) {
          failure ??= new Error('This memory was changed meanwhile.');
          transaction.abort();
        } else if (--open === 0) {
          for (const row of removed) store.delete(rowKey(row));
          for (const row of added) store.add(row, rowKey(row));
        }
      };
    }
    transaction.onabort = () =>
      reject(
        failure ??
          transaction.error ??
          new Error('The memory could not be moved.'),
      );
    transaction.oncomplete = () => resolve();
  });
  changed();
}

async function entryRows(account: string, scope: MemoryPlace, id: string) {
  const db = await assistantDatabase();
  return new Promise<StoredMemory[]>((resolve, reject) => {
    const request = db
      .transaction('agent-memory')
      .objectStore('agent-memory')
      .index('entry')
      .getAll([account, scope, id]);
    request.onsuccess = () =>
      resolve(
        (request.result as StoredMemory[]).sort(
          (a, b) => a.revision - b.revision,
        ),
      );
    request.onerror = () => reject(request.error);
  });
}

/** Moves an entry with its earlier versions; the result can undo it. */
export async function moveAgentMemory(
  account: string,
  key: CryptoKey,
  move: Pick<AgentMemoryMove, 'id' | 'revision' | 'from' | 'to'>,
): Promise<MemoryUndo> {
  const { id, revision } = move;
  const from = memoryPlaceSchema.parse(move.from);
  const to = memoryPlaceSchema.parse(move.to);
  const [removed, there] = await Promise.all([
    entryRows(account, from, id),
    entryRows(account, to, id),
  ]);
  if (from === to || removed.at(-1)?.revision !== revision)
    throw new Error('This memory was changed meanwhile.');
  const versions = await Promise.all(
    removed.map((row) => openMemory(key, row)),
  );
  const last = there.at(-1);
  const known = last && (await openMemory(key, last));
  const newest = versions.at(-1)!;
  // A copy made earlier only gets the newest text, as its next version.
  const wanted = !known
    ? versions
    : known.text === newest.text && known.kind === newest.kind
      ? []
      : [{ ...newest, revision: known.revision + 1 }];
  const added = await Promise.all(
    wanted.map(async ({ revision: number, kind, text, savedAt }) => ({
      ...{ account, scope: to, id, revision: number },
      payload: await encryptVault(
        key,
        memoryContext({ account, scope: to, id }),
        number,
        memoryContentSchema.parse({ kind, text, savedAt }),
      ),
    })),
  );
  const change = { removed, added };
  await exchangeRows(account, id, change, [
    [from, revision],
    [to, known?.revision ?? 0],
  ]);
  return change;
}

/** Puts an entry back exactly as it was before the move. */
export async function undoMemoryMove(
  account: string,
  { id, from, to }: Pick<AgentMemoryMove, 'id' | 'from' | 'to'>,
  { removed, added }: MemoryUndo,
) {
  const newest =
    added.at(-1)?.revision ??
    (await entryRows(account, to, id)).at(-1)?.revision ??
    0;
  await exchangeRows(account, id, { removed: added, added: removed }, [
    [from, 0],
    [to, newest],
  ]);
}

/** All of them, those that share the most words with the question first. */
export function rankMemory(
  entries: (AgentMemory & { place: MemoryPlace })[],
  question: string,
): OtherMemory[] {
  const words = [
    ...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)),
  ].slice(0, 100);
  return entries
    .map((entry) => {
      const text = entry.text.toLowerCase();
      return {
        entry,
        score: words.filter((word) => text.includes(word)).length,
      };
    })
    .sort((a, b) => b.score - a.score || b.entry.savedAt - a.entry.savedAt)
    .map(({ entry: { id, revision, kind, text, place } }) => ({
      ...{ place, id, revision, kind, text },
    }));
}
/** The first of them, handed over from the start. */
export function startingMemory(ranked: OtherMemory[]) {
  let room: number = OTHER_MEMORY.startChars;
  return ranked
    .slice(0, OTHER_MEMORY.startEntries)
    .filter(({ text }) => (room -= text.length) >= 0);
}
