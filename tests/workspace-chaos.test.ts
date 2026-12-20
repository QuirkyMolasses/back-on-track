import { describe, it, expect } from 'vitest';
import {
  applyWorkspaceChanges,
  createCourse,
  emptyWorkspace,
  type WorkspaceSnapshot,
} from '../packages/domain/src/index';
import {
  acknowledge,
  editReplica,
  prepareRequest,
  receiveSnapshot,
  replicaSchema,
  visibleWorkspace,
  type Replica,
} from '../apps/web/src/workspace-store';
import { fixtureCourse } from './helpers';
function random(seed: number) {
  let state = seed;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % max;
  };
}

describe('seeded synchronization fault sequences', () => {
  it.each(Array.from({ length: 32 }, (_, seed) => seed + 1))(
    'converges without losing work through reordered snapshots, interrupted saves and reloads (seed %i)',
    (seed) => {
      const pick = random(seed),
        course = fixtureCourse();
      let server: WorkspaceSnapshot = {
        revision: 1,
        workspace: { ...emptyWorkspace(), courses: [course] },
        documents: [],
        archive: [],
        conflicts: [],
      };
      let replica: Replica = {
        snapshot: structuredClone(server),
        pending: [],
        request: null,
      };
      const receipts = new Map<
        string,
        { snapshot: WorkspaceSnapshot; acknowledged: string[] }
      >();
      const snapshots = [structuredClone(server)];
      const imported = new Set<string>();
      let expectedCompletion = course.items[0]!.completion,
        expectedWeight = course.items[0]!.weightOverride;
      let committed = 0;
      function submit(drop: boolean) {
        replica = prepareRequest(replica);
        const request = replica.request;
        if (!request) return;
        let receipt = receipts.get(request.requestId);
        if (!receipt) {
          const result = applyWorkspaceChanges(
            server.workspace,
            request.changes,
          );
          expect(result.conflicts, `seed ${seed}`).toEqual([]);
          server = {
            ...server,
            workspace: result.workspace,
            revision: server.revision + 1,
          };
          receipt = {
            snapshot: structuredClone(server),
            acknowledged: request.changes.map((c) => c.id),
          };
          receipts.set(request.requestId, receipt);
          snapshots.push(structuredClone(server));
          committed++;
        }
        if (!drop)
          replica = acknowledge(
            replica,
            receipt.acknowledged,
            receipt.snapshot,
          );
      }
      for (let step = 0; step < 100; step++) {
        switch (pick(7)) {
          case 0:
          case 1: {
            const next = structuredClone(visibleWorkspace(replica));
            const item = next.courses[0]!.items[0]!;
            if (pick(2)) item.completion = expectedCompletion = pick(101) / 100;
            else item.weightOverride = expectedWeight = pick(6) + 1;
            replica = editReplica(replica, next);
            break;
          }
          case 2: {
            const added = createCourse(
              `Imported ${seed}/${step}`,
              '2026-10-29',
            );
            imported.add(added.id);
            server = {
              ...server,
              revision: server.revision + 1,
              workspace: {
                ...server.workspace,
                courses: [...server.workspace.courses, added],
              },
            };
            snapshots.push(structuredClone(server));
            break;
          }
          case 3:
            submit(Boolean(pick(2)));
            break;
          case 4:
            replica = receiveSnapshot(
              replica,
              structuredClone(snapshots[pick(snapshots.length)]!),
            );
            break;
          case 5:
            replica = replicaSchema.parse(JSON.parse(JSON.stringify(replica)));
            break;
          case 6:
            replica = prepareRequest(replica);
            break;
        }
        expect(
          visibleWorkspace(replica).courses[0]!.items[0]!.completion,
          `seed ${seed}, step ${step}`,
        ).toBe(expectedCompletion);
      }
      for (let i = 0; i < 5 && (replica.request || replica.pending.length); i++)
        submit(false);
      replica = receiveSnapshot(replica, server);
      expect(replica.pending).toEqual([]);
      expect(replica.request).toBeNull();
      expect(server.workspace.courses[0]!.items[0]!.completion).toBe(
        expectedCompletion,
      );
      expect(server.workspace.courses[0]!.items[0]!.weightOverride).toBe(
        expectedWeight,
      );
      expect(
        new Set(
          visibleWorkspace(replica)
            .courses.slice(1)
            .map((c) => c.id),
        ),
      ).toEqual(imported);
      expect(receipts.size).toBe(committed);
    },
  );
});
