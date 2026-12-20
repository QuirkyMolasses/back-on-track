import { z } from 'zod';
import {
  agentMemoryKindSchema,
  agentMemoryProposalSchema,
  agentScopeSchema,
  type AgentMemoryProposal,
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
type MemoryScope = AgentScope | 'global';
type StoredMemory = {
  account: string;
  scope: MemoryScope;
  id: string;
  revision: number;
  payload: Ciphertext;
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
    global: global.map(({ kind, text }) => ({ kind, text })),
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
    transaction.oncomplete = () => resolve({ id, revision, ...content });
  });
}

export async function saveProjectMemory(
  account: string,
  scope: AgentScope,
  key: CryptoKey,
  raw: AgentMemoryProposal,
  signal: AbortSignal,
) {
  const project = agentScopeSchema.parse(scope);
  const proposal = agentMemoryProposalSchema.parse(raw);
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
