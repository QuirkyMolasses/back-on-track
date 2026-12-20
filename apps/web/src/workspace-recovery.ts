import { z } from 'zod';
import { workspaceSnapshotSchema } from '../../../packages/domain/src/index';
import { apiRequest } from './push';
import {
  acknowledge,
  prepareRequest,
  readReplica,
  replicaKeys,
  writeReplica,
} from './workspace-store';
export const replicaLock = (key: string) => `bot:workspace-owner:${key}`;

// A tab owns its outbox while alive. The browser releases Web Locks even after
// a crash, allowing another tab to finish those requests with the same IDs.
export async function recoverClosedTabs(
  account: string,
  ownKey: string,
  alive: () => boolean,
) {
  if (!navigator.locks) return null;
  let failure: unknown = null;
  for (const key of await replicaKeys(account)) {
    if (key === ownKey || !alive()) continue;
    await navigator.locks.request(
      replicaLock(key),
      { ifAvailable: true },
      async (lock) => {
        if (!lock || !alive()) return;
        try {
          let replica = await readReplica(key);
          while (
            replica &&
            alive() &&
            (replica.pending.length ||
              replica.choices?.length ||
              replica.request)
          ) {
            replica = prepareRequest(replica);
            await writeReplica(key, replica);
            const request = replica.request!;
            const response = z
              .object({ acknowledged: z.array(z.string()) })
              .passthrough()
              .parse(
                await apiRequest(
                  '/api/workspace/changes',
                  'POST',
                  request,
                  account,
                ),
              );
            if (
              request.changes.some((c) => !response.acknowledged.includes(c.id))
            )
              throw new Error('Speicherung noch nicht bestätigt.');
            replica = acknowledge(
              replica,
              response.acknowledged,
              workspaceSnapshotSchema.parse(response),
            );
            await writeReplica(key, replica);
          }
        } catch (error) {
          failure = error;
        }
      },
    );
  }
  return failure;
}
