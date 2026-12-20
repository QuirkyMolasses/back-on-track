import { z } from 'zod';
import { readCachedText } from './private-local-cache';
import {
  emptyHabits,
  habitsSnapshotSchema,
  habitRequestSchema,
  applyHabitAction,
  finalizeHabitFreezes,
  type HabitsSnapshot,
  type HabitAction,
  type PaceHistoryEntry,
} from '../../../packages/domain/src/index';
export const habitsReplicaSchema = z.object({
  snapshot: habitsSnapshotSchema,
  pending: z.array(habitRequestSchema),
});
export type HabitsReplica = z.infer<typeof habitsReplicaSchema>;
export const habitsStorageKey = (account?: string) =>
  `bot:habits:v1:${account ?? 'local'}`;
export async function readHabitsReplica(
  key: string,
  account?: string,
): Promise<HabitsReplica> {
  const raw = await readCachedText(key, account);
  return raw
    ? habitsReplicaSchema.parse(JSON.parse(raw))
    : { snapshot: emptyHabits(), pending: [] };
}
export function visibleHabits(
  replica: HabitsReplica,
  today: string,
): HabitsSnapshot {
  return replica.pending.reduce(
    (state, request) => applyHabitAction(state, request.action, today),
    replica.snapshot,
  );
}
export function editHabitsReplica(
  replica: HabitsReplica,
  action: HabitAction,
  today: string,
  cloud: boolean,
  history: PaceHistoryEntry[] = [],
  initializeProgram = false,
): HabitsReplica {
  if (
    initializeProgram &&
    action.type === 'program' &&
    visibleHabits(replica, today).program
  )
    return replica;
  // Validate against the visible state before journaling a new intent.
  const visible = applyHabitAction(
    cloud
      ? visibleHabits(replica, today)
      : finalizeHabitFreezes(visibleHabits(replica, today), history, today),
    action,
    today,
  );
  return cloud
    ? {
        ...replica,
        pending: [
          ...replica.pending,
          { requestId: crypto.randomUUID(), action },
        ],
      }
    : {
        snapshot: { ...visible, revision: replica.snapshot.revision + 1 },
        pending: [],
      };
}
export function receiveHabits(
  replica: HabitsReplica,
  snapshot: HabitsSnapshot,
  acknowledged?: string,
): HabitsReplica {
  return {
    snapshot:
      snapshot.revision >= replica.snapshot.revision
        ? snapshot
        : replica.snapshot,
    pending: replica.pending.filter(
      (request) => request.requestId !== acknowledged,
    ),
  };
}
