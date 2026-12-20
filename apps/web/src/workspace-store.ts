import {
  applyWorkspaceChanges,
  changeValue,
  isProjectLinkChange,
  workspaceChanges,
  workspaceSnapshotSchema,
  workspaceChangeSchema,
  type Workspace,
  type WorkspaceSnapshot,
} from '../../../packages/domain/src/index';
import { z } from 'zod';
import {
  encryptCache,
  migrateCachedRecord,
  migrateCachedText,
  openCache,
  readCachedRecord,
  readCachedText,
  requireLocalKey,
  writeCachedRecord,
} from './private-local-cache';
import { singleStoreDatabase } from './indexed-db';

const requestSchema = z.object({
  requestId: z.string().uuid(),
  baseRevision: z.number(),
  changes: z.array(workspaceChangeSchema),
  resolutions: z.array(
    z.object({ id: z.string().uuid(), choice: z.enum(['local', 'remote']) }),
  ),
});
export const replicaSchema = z.object({
  snapshot: workspaceSnapshotSchema,
  pending: z.array(workspaceChangeSchema),
  request: requestSchema.nullable(),
  choices: z
    .array(
      z.object({ id: z.string().uuid(), choice: z.enum(['local', 'remote']) }),
    )
    .optional(),
});
export type Replica = z.infer<typeof replicaSchema>;
export function visibleWorkspace(replica: Replica): Workspace {
  return applyWorkspaceChanges(
    replica.snapshot.workspace,
    replica.pending,
    true,
  ).workspace;
}
export function editReplica(replica: Replica, next: Workspace): Replica {
  let pending = structuredClone(replica.pending);
  const sent = new Set(replica.request?.changes.map((c) => c.id));
  const descendant = (path: string[], parent: string[]) =>
    path.length > parent.length &&
    parent.every((part, index) => path[index] === part);
  for (const change of workspaceChanges(visibleWorkspace(replica), next)) {
    const ancestor = pending.find(
      (candidate) =>
        !sent.has(candidate.id) &&
        !candidate.remove &&
        (!isProjectLinkChange(change.path) ||
          isProjectLinkChange(candidate.path)) &&
        descendant(change.path, candidate.path),
    );
    if (ancestor) {
      // A queued entity addition already contains its child fields. Keep its
      // latest value together instead of sending stale child edits afterward.
      const current = structuredClone(changeValue(next, ancestor.path));
      if (
        ancestor.path[0] === 'projects' &&
        ancestor.path.length === 2 &&
        current &&
        typeof current === 'object' &&
        'links' in current
      )
        delete current.links;
      ancestor.after = current;
      pending = pending.filter(
        (candidate) =>
          sent.has(candidate.id) || !descendant(candidate.path, ancestor.path),
      );
      continue;
    }
    const superseded = pending.filter(
      (candidate) =>
        !sent.has(candidate.id) && descendant(candidate.path, change.path),
    );
    pending = pending.filter((candidate) => !superseded.includes(candidate));
    const previous = pending.find(
      (c) =>
        !sent.has(c.id) &&
        JSON.stringify(c.path) === JSON.stringify(change.path),
    );
    if (previous)
      Object.assign(previous, { after: change.after, remove: change.remove });
    else {
      // Deleting an item supersedes its unsent field edits. Its expected
      // server value must exclude those edits, while retaining in-flight ones.
      const discarded = new Set(superseded.map((candidate) => candidate.id));
      const before = superseded.length
        ? changeValue(
            visibleWorkspace({
              ...replica,
              pending: replica.pending.filter(
                (candidate) => !discarded.has(candidate.id),
              ),
            }),
            change.path,
          )
        : change.before;
      pending.push({ ...change, before });
    }
  }
  return {
    ...replica,
    pending,
  };
}
export function receiveSnapshot(
  replica: Replica,
  snapshot: WorkspaceSnapshot,
): Replica {
  // An older request may finish after a newer realtime refresh.
  return snapshot.revision < replica.snapshot.revision
    ? replica
    : { ...replica, snapshot };
}
export function acknowledge(
  replica: Replica,
  ids: string[],
  snapshot: WorkspaceSnapshot,
): Replica {
  const accepted = new Set(ids);
  return {
    ...receiveSnapshot(replica, snapshot),
    request: null,
    choices: (replica.choices ?? []).filter(
      (c) =>
        !replica.request?.resolutions.some(
          (r) => r.id === c.id && r.choice === c.choice,
        ),
    ),
    pending: replica.pending.filter((c) => !accepted.has(c.id)),
  };
}
export function prepareRequest(replica: Replica): Replica {
  if (replica.request || (!replica.pending.length && !replica.choices?.length))
    return replica;
  return {
    ...replica,
    request: {
      requestId: crypto.randomUUID(),
      baseRevision: replica.snapshot.revision,
      changes: replica.pending.slice(0, 2000),
      resolutions: (replica.choices ?? []).slice(0, 100),
    },
  };
}

const db = singleStoreDatabase('back-on-track-workspaces', 'accounts');
const replicaSlot = (id: string) => `workspace-replica/${id}`;
const journalSlot = (id: string) => `bot:pending:${id}`;
const replicaOwner = (id: string) => id.split(':')[0]!;

export async function readReplica(id: string): Promise<Replica | null> {
  const account = replicaOwner(id);
  const key = requireLocalKey(account);
  const journal = await readCachedText(journalSlot(id), account);
  if (journal) return replicaSchema.parse(JSON.parse(journal));
  const stored = await readCachedRecord(await db(), id);
  return stored === undefined
    ? null
    : replicaSchema.parse(
        await openCache(account, replicaSlot(id), key, stored),
      );
}
export async function replicaKeys(account: string): Promise<string[]> {
  const database = await db();
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const request = database
      .transaction('accounts')
      .objectStore('accounts')
      .getAllKeys();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const prefix = `${account}:`;
  const result = new Set(
    keys.filter(
      (key): key is string => typeof key === 'string' && key.startsWith(prefix),
    ),
  );
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(`bot:pending:${prefix}`))
      result.add(key.slice('bot:pending:'.length));
  }
  return [...result];
}
let writes = Promise.resolve();
export function writeReplica(id: string, replica: Replica) {
  const account = replicaOwner(id);
  const key = requireLocalKey(account);
  const slot = journalSlot(id);
  const text = JSON.stringify(replica);
  if (!key) localStorage.setItem(slot, text);
  writes = writes
    .catch(() => {})
    .then(async () => {
      const database = await db();
      const journal = localStorage.getItem(slot);
      const value = key
        ? await encryptCache(account, replicaSlot(id), key, replica)
        : replica;
      await writeCachedRecord(database, id, value);
      if ((key || journal === text) && localStorage.getItem(slot) === journal)
        localStorage.removeItem(slot);
    });
  return writes;
}

export async function migrateWorkspaceReplicas(
  account: string,
  key: CryptoKey,
) {
  const database = await db();
  for (const id of await replicaKeys(account)) {
    await migrateCachedText(account, journalSlot(id), key);
    await migrateCachedRecord(database, id, account, replicaSlot(id), key);
  }
}
