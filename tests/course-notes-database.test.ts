import { expect, it } from 'vitest';
import {
  emptyWorkspace,
  workspaceChanges,
  workspaceSnapshotSchema,
} from '../packages/domain/src/index';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { fixtureCourse } from './helpers';
import { fixtureAccount, startWorkspaceBackend } from './e2e/workspace-backend';

it('retains cloud notes through independent edits, legacy saves and archiving, and can clear them', async () => {
  const backend = await startWorkspaceBackend();
  const snapshot = async () => {
    const response = await fetch(backend.origin + '/api/workspace', {
      headers: { Authorization: 'Bearer fixture-user' },
    });
    expect(response.status).toBe(200);
    return workspaceSnapshotSchema.parse(await response.json());
  };
  const save = async (
    before: Awaited<ReturnType<typeof snapshot>>,
    after: typeof before.workspace,
  ) => {
    const response = await fetch(backend.origin + '/api/workspace/changes', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        baseRevision: before.revision,
        changes: workspaceChanges(before.workspace, after),
      }),
    });
    const result = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(200);
    return workspaceSnapshotSchema.parse(result);
  };
  try {
    const course = fixtureCourse();
    const initial = await snapshot();
    const base = await save(initial, {
      ...emptyWorkspace(),
      courses: [course],
    });
    const note = 'Review eigenvalues.\nAsk about the proof.';
    await save(base, {
      ...base.workspace,
      courses: [{ ...course, notes: note }],
    });
    const edited = await save(base, {
      ...base.workspace,
      courses: [{ ...course, description: 'Updated on another device' }],
    });
    expect(edited.conflicts).toEqual([]);
    expect(edited.workspace.courses[0]).toMatchObject({
      notes: note,
      description: 'Updated on another device',
    });
    const legacy = structuredClone(edited.workspace);
    delete legacy.courses[0]!.notes;
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [fixtureAccount],
    );
    await backend.db.query('select save_workspace($1::jsonb,$2)', [
      JSON.stringify(legacy),
      edited.revision,
    ]);
    const retained = await snapshot();
    expect(retained.workspace.courses[0]!.notes).toBe(note);
    const archived = await save(retained, {
      ...retained.workspace,
      courses: [],
    });
    expect(archived.archive[0]!.course.notes).toBe(note);
    const restored = await save(archived, {
      ...archived.workspace,
      courses: [archived.archive[0]!.course],
    });
    await save(restored, {
      ...restored.workspace,
      courses: [{ ...restored.workspace.courses[0]!, notes: '' }],
    });
    expect((await snapshot()).workspace.courses[0]!.notes).toBe('');
  } finally {
    await backend.close();
  }
}, 30000);

it('retains notes in the encrypted account database across reopening, legacy saves and clearing', () => {
  const course = fixtureCourse({ notes: 'Review the proof.\nAsk on Tuesday.' });
  const workspace = { ...emptyWorkspace(), courses: [course] };
  const db = new PrivateContentDatabase(fixtureAccount, {
    version: 1,
    tables: {},
  });
  db.saveWorkspace(workspace, 0);
  const reopened = new PrivateContentDatabase(
    fixtureAccount,
    JSON.parse(JSON.stringify(db.state)),
  );
  expect(reopened.snapshot().workspace.courses[0]!.notes).toBe(course.notes);
  const legacy = structuredClone(workspace);
  delete legacy.courses[0]!.notes;
  reopened.saveWorkspace(legacy, 1);
  expect(reopened.snapshot().workspace.courses[0]!.notes).toBe(course.notes);
  reopened.saveWorkspace(
    { ...workspace, courses: [{ ...course, notes: '' }] },
    2,
  );
  expect(reopened.snapshot().workspace.courses[0]!.notes).toBe('');
});
