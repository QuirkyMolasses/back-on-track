// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  emptyWorkspace,
  createCourse,
  workspaceChanges,
  applyWorkspaceChanges,
  recoverLegacyWorkspace,
  type WorkspaceSnapshot,
} from '../packages/domain/src/index';
import {
  editReplica,
  visibleWorkspace,
  prepareRequest,
  acknowledge,
  receiveSnapshot,
  readReplica,
  writeReplica,
  type Replica,
} from '../apps/web/src/workspace-store';
import { fixtureCourse, fixtureItem } from './helpers';
function fixture(): Replica {
  const workspace = { ...emptyWorkspace(), courses: [fixtureCourse()] };
  return {
    snapshot: {
      revision: 1,
      workspace,
      documents: [],
      archive: [],
      conflicts: [],
    },
    pending: [],
    request: null,
  };
}
beforeEach(() => localStorage.clear());
describe('automatic workspace synchronization', () => {
  it('merges progress with imported courses and document tasks without replacing either', () => {
    const r = fixture();
    const edited = structuredClone(r.snapshot.workspace);
    edited.courses[0]!.items[0]!.completion = 0.75;
    const remote = structuredClone(r.snapshot.workspace);
    remote.courses.push(createCourse('New favourite', '2026-10-29'));
    const merged = applyWorkspaceChanges(
      remote,
      workspaceChanges(r.snapshot.workspace, edited),
    );
    expect(merged.conflicts).toEqual([]);
    expect(merged.workspace.courses).toHaveLength(2);
    expect(merged.workspace.courses[0]!.items[0]!.completion).toBe(0.75);
  });
  it('reports only a conflicting field while saving unrelated changes', () => {
    const r = fixture();
    const edited = structuredClone(r.snapshot.workspace);
    edited.courses[0]!.name = 'Local name';
    edited.courses[0]!.items[0]!.completion = 0.5;
    const remote = structuredClone(r.snapshot.workspace);
    remote.courses[0]!.name = 'Other name';
    const merged = applyWorkspaceChanges(
      remote,
      workspaceChanges(r.snapshot.workspace, edited),
    );
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]!.path.at(-1)).toBe('name');
    expect(merged.workspace.courses[0]!.name).toBe('Other name');
    expect(merged.workspace.courses[0]!.items[0]!.completion).toBe(0.5);
  });
  it('preserves edits made while an earlier request is in flight and retries the same request ID', () => {
    let r = fixture();
    let edited = structuredClone(visibleWorkspace(r));
    edited.courses[0]!.name = 'First';
    r = prepareRequest(editReplica(r, edited));
    const request = r.request!;
    edited = structuredClone(visibleWorkspace(r));
    edited.courses[0]!.name = 'Second';
    r = editReplica(r, edited);
    expect(prepareRequest(r).request!.requestId).toBe(request.requestId);
    const saved: WorkspaceSnapshot = {
      ...r.snapshot,
      revision: 2,
      workspace: applyWorkspaceChanges(r.snapshot.workspace, request.changes)
        .workspace,
    };
    r = acknowledge(
      r,
      request.changes.map((c) => c.id),
      saved,
    );
    expect(r.pending).toHaveLength(1);
    expect(visibleWorkspace(r).courses[0]!.name).toBe('Second');
    expect(prepareRequest(r).request!.requestId).not.toBe(request.requestId);
  });
  it('coalesces rapid edits before sending to prevent multiple conflicts for one field', () => {
    let r = fixture();
    for (const name of ['A', 'AB', 'ABC']) {
      const next = structuredClone(visibleWorkspace(r));
      next.courses[0]!.name = name;
      r = editReplica(r, next);
    }
    expect(r.pending).toHaveLength(1);
    expect(r.pending[0]!.after).toBe('ABC');
  });
  it.each([false, true])(
    'removes queued item edits superseded by deletion (new item: %s)',
    (newItem) => {
      let replica = fixture();
      let next = structuredClone(visibleWorkspace(replica));
      if (newItem) {
        next.courses[0]!.items.push(
          fixtureItem(next.courses[0]!.categories[0]!.id),
        );
        replica = editReplica(replica, next);
      }
      const itemId = next.courses[0]!.items.at(-1)!.id;
      next = structuredClone(visibleWorkspace(replica));
      next.courses[0]!.items.find((item) => item.id === itemId)!.completion = 1;
      replica = editReplica(replica, next);
      next = structuredClone(visibleWorkspace(replica));
      next.courses[0]!.items = next.courses[0]!.items.filter(
        (item) => item.id !== itemId,
      );
      replica = editReplica(replica, next);
      const saved = applyWorkspaceChanges(
        replica.snapshot.workspace,
        replica.pending,
      );
      expect(saved.conflicts).toEqual([]);
      expect(saved.workspace).toEqual(next);
    },
  );
  it('retains the sent addition while discarding later unsent edits before deleting that item', () => {
    let replica = fixture();
    let next = structuredClone(visibleWorkspace(replica));
    const item = fixtureItem(next.courses[0]!.categories[0]!.id);
    next.courses[0]!.items.push(item);
    replica = prepareRequest(editReplica(replica, next));
    const sent = structuredClone(replica.request!);
    next = structuredClone(visibleWorkspace(replica));
    next.courses[0]!.items.at(-1)!.completion = 1;
    replica = editReplica(replica, next);
    next = structuredClone(visibleWorkspace(replica));
    next.courses[0]!.items.pop();
    replica = editReplica(replica, next);
    expect(replica.request).toEqual(sent);
    const first = applyWorkspaceChanges(
      replica.snapshot.workspace,
      sent.changes,
    );
    expect(first.conflicts).toEqual([]);
    replica = acknowledge(
      replica,
      sent.changes.map((change) => change.id),
      {
        ...replica.snapshot,
        revision: 2,
        workspace: first.workspace,
      },
    );
    const second = applyWorkspaceChanges(
      replica.snapshot.workspace,
      replica.pending,
    );
    expect(second.conflicts).toEqual([]);
    expect(second.workspace).toEqual(next);
  });
  it('folds edits into an unsent added course so later child removals cannot leave stale field changes', () => {
    let replica = fixture();
    let next = structuredClone(visibleWorkspace(replica));
    next.courses.push(fixtureCourse());
    replica = editReplica(replica, next);
    next = structuredClone(visibleWorkspace(replica));
    next.courses[1]!.items[0]!.completion = 1;
    replica = editReplica(replica, next);
    next = structuredClone(visibleWorkspace(replica));
    next.courses[1]!.items = [];
    next.courses[1]!.categories = [];
    replica = editReplica(replica, next);
    const saved = applyWorkspaceChanges(
      replica.snapshot.workspace,
      replica.pending,
    );
    expect(replica.pending).toHaveLength(1);
    expect(saved.conflicts).toEqual([]);
    expect(saved.workspace).toEqual(next);
  });
  it('journals conflict choices during another in-flight edit and submits them next', () => {
    let r = fixture();
    const next = structuredClone(visibleWorkspace(r));
    next.courses[0]!.name = 'Editing';
    r = prepareRequest(editReplica(r, next));
    const first = r.request!;
    const conflictId = crypto.randomUUID();
    r = { ...r, choices: [{ id: conflictId, choice: 'local' }] };
    r = acknowledge(
      r,
      first.changes.map((c) => c.id),
      { ...r.snapshot, revision: 2, workspace: next },
    );
    expect(r.choices).toHaveLength(1);
    r = prepareRequest(r);
    expect(r.request!.resolutions).toEqual([
      { id: conflictId, choice: 'local' },
    ]);
    r = acknowledge(r, [], { ...r.snapshot, revision: 3 });
    expect(r.choices).toEqual([]);
  });
  it('ignores an older snapshot arriving after a newer snapshot', () => {
    const r = fixture();
    expect(
      receiveSnapshot(r, { ...r.snapshot, revision: 0 }).snapshot.revision,
    ).toBe(1);
  });
  it('persists offline edits and in-flight requests across reloads, isolated by account', async () => {
    let r = fixture();
    const next = structuredClone(visibleWorkspace(r));
    next.courses[0]!.name = 'Offline';
    r = prepareRequest(editReplica(r, next));
    await writeReplica('account-a', r);
    const loaded = await readReplica('account-a');
    expect(loaded!.request!.requestId).toBe(r.request!.requestId);
    expect(visibleWorkspace(loaded!).courses[0]!.name).toBe('Offline');
    expect(await readReplica('account-b')).toBeNull();
  });
  it('recovers legacy edits without deleting remote additions', () => {
    const r = fixture();
    const local = structuredClone(r.snapshot.workspace);
    local.courses[0]!.items[0]!.completion = 0.9;
    local.courses[0]!.notes = 'Keep this reminder.';
    const remote = structuredClone(r.snapshot.workspace);
    remote.courses.push(createCourse('New remote', '2026-10-29'));
    const merged = recoverLegacyWorkspace(local, remote);
    expect(merged.courses).toHaveLength(2);
    expect(merged.courses[0]!.items[0]!.completion).toBe(0.9);
    expect(merged.courses[0]!.notes).toBe('Keep this reminder.');
    delete local.courses[0]!.notes;
    expect(recoverLegacyWorkspace(local, merged).courses[0]!.notes).toBe(
      'Keep this reminder.',
    );
  });
});
