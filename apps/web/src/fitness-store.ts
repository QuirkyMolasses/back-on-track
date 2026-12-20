import { z } from 'zod';
import {
  fitnessSnapshotSchema,
  fitnessRequestSchema,
  advanceFitness,
  fitnessDate,
  applyFitnessRequest,
  type FitnessState,
  type FitnessSnapshot,
  type FitnessRequest,
} from '../../../packages/domain/src/index';
import {
  encryptCache,
  migrateCachedRecord,
  openCache,
  readCachedRecord,
  requireLocalKey,
  writeCachedRecord,
} from './private-local-cache';
import { singleStoreDatabase } from './indexed-db';
export const fitnessReplicaSchema = z.object({
  snapshot: fitnessSnapshotSchema,
  pending: z.array(fitnessRequestSchema),
});
export type FitnessReplica = z.infer<typeof fitnessReplicaSchema>;
export const fitnessStorageKey = (account?: string) => account ?? 'local';
const database = singleStoreDatabase('back-on-track-fitness', 'accounts');
export async function readFitnessReplica(
  key: string,
): Promise<FitnessReplica | null> {
  const secret = requireLocalKey(key);
  const value = await readCachedRecord(await database(), key);
  return value === undefined
    ? null
    : fitnessReplicaSchema.parse(
        await openCache(key, 'fitness-replica', secret, value),
      );
}
export async function writeFitnessReplica(key: string, value: FitnessReplica) {
  const secret = requireLocalKey(key);
  const stored = secret
    ? await encryptCache(key, 'fitness-replica', secret, value)
    : value;
  await writeCachedRecord(await database(), key, stored);
  try {
    localStorage.setItem(`bot:fitness:changed:${key}`, crypto.randomUUID());
  } catch {
    // The durable IndexedDB commit succeeded. Cross-tab polling remains available
    // when browser policy or quota blocks this best-effort notification.
  }
}
export async function migrateFitnessReplica(account: string, key: CryptoKey) {
  await migrateCachedRecord(
    await database(),
    account,
    account,
    'fitness-replica',
    key,
  );
}
export function visibleFitness(
  replica: FitnessReplica,
  now = Date.now(),
): FitnessState | null {
  if (!replica.snapshot.state) return null;
  const today = fitnessDate(replica.snapshot.state.timeZone, now);
  return replica.pending.reduce(
    (state, request) => applyFitnessRequest(state, request, today).state,
    advanceFitness(replica.snapshot.state, today),
  );
}
export function receiveFitness(
  replica: FitnessReplica,
  snapshot: FitnessSnapshot,
  acknowledged?: string,
): FitnessReplica {
  return {
    snapshot:
      snapshot.revision >= replica.snapshot.revision
        ? snapshot
        : replica.snapshot,
    pending: replica.pending.filter((r) => r.requestId !== acknowledged),
  };
}
export function appendFitnessRequest(
  replica: FitnessReplica,
  request: FitnessRequest,
  cloud: boolean,
  now = Date.now(),
) {
  const current = visibleFitness(replica, now);
  if (!current) throw new Error('Fitness is still loading');
  const changed = applyFitnessRequest(
    current,
    request,
    fitnessDate(current.timeZone, now),
  );
  return {
    replica: cloud
      ? { ...replica, pending: [...replica.pending, request] }
      : {
          snapshot: {
            revision: replica.snapshot.revision + 1,
            state: changed.state,
          },
          pending: [],
        },
    outcome: changed.outcome,
  };
}
