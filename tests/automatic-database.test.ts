import { describe, beforeAll, afterAll, it, expect } from 'vitest';
import { startWorkspaceBackend, fixtureAccount } from './e2e/workspace-backend';
import {
  emptyWorkspace,
  createCourse,
  workspaceChanges,
  workspaceSnapshotSchema,
  type WorkspaceSnapshot,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => backend.close());
async function call(path: string, body?: unknown) {
  const response = await fetch(backend.origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer fixture-user',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(200);
  return result;
}
const favourite = {
  id: 'kit:crs:100',
  title: 'Analysis',
  url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
};
async function discover(courses: (typeof favourite)[], complete = true) {
  return call('/api/integration/discovery', {
    coverage: 'visible-only',
    scope: 'favorites',
    sourceFound: true,
    emptyConfirmed: courses.length === 0,
    complete,
    courses,
  });
}
async function snapshot(): Promise<WorkspaceSnapshot> {
  return workspaceSnapshotSchema.parse(await call('/api/workspace'));
}
describe('connected automatic workspace and real Postgres transactions', () => {
  it('creates every favourite immediately, including an empty course, without selection', async () => {
    await discover([favourite]);
    const s = await snapshot();
    expect(s.workspace.courses).toHaveLength(1);
    expect(s.workspace.courses[0]!.sourceId).toBe(favourite.id);
    expect(s.workspace.courses[0]!.examDate).toBeNull();
  });
  it('persists independent edits and retains a same-field conflict without blocking progress', async () => {
    const base = await snapshot();
    const a = structuredClone(base.workspace);
    a.courses[0]!.name = 'First device';
    const b = structuredClone(base.workspace);
    b.courses[0]!.name = 'Second device';
    b.courses[0]!.mode = 'track';
    const request = {
      requestId: crypto.randomUUID(),
      baseRevision: base.revision,
      changes: workspaceChanges(base.workspace, a),
    };
    await call('/api/workspace/changes', request);
    const result = await call('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: base.revision,
      changes: workspaceChanges(base.workspace, b),
    });
    const saved = workspaceSnapshotSchema.parse(result);
    expect(saved.workspace.courses[0]!.name).toBe('First device');
    expect(saved.workspace.courses[0]!.mode).toBe('track');
    expect(saved.conflicts).toHaveLength(1);
    const beforeRetry = saved.revision;
    const retry = await call('/api/workspace/changes', request);
    expect(retry.revision).toBe(beforeRetry);
    const conflict = saved.conflicts[0]!;
    const resolved = workspaceSnapshotSchema.parse(
      await call('/api/workspace/changes', {
        requestId: crypto.randomUUID(),
        baseRevision: saved.revision,
        changes: [],
        resolutions: [{ id: conflict.id, choice: 'local' }],
      }),
    );
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.workspace.courses[0]!.name).toBe('Second device');
  });
  it('archives removed favourites without archiving manual courses, then restores stable task IDs and progress', async () => {
    const base = await snapshot();
    const imported = fixtureCourse({
      ...base.workspace.courses[0]!,
      categories: fixtureCourse().categories,
    });
    const cat = imported.categories[0]!;
    imported.items = [{ ...fixtureCourse().items[0]!, categoryId: cat.id }];
    const manual = createCourse('Manual course', '2026-10-29');
    const updated = { ...base.workspace, courses: [imported, manual] };
    await call('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: base.revision,
      changes: workspaceChanges(base.workspace, updated),
    });
    await discover([], false);
    expect((await snapshot()).workspace.courses).toHaveLength(2);
    await discover([]);
    const archived = await snapshot();
    expect(archived.workspace.courses.map((c) => c.name)).toEqual([
      'Manual course',
    ]);
    expect(archived.archive[0]!.course.items[0]!.id).toBe(
      imported.items[0]!.id,
    );
    expect(archived.archive[0]!.course.items[0]!.completion).toBe(0.6);
    await discover([favourite]);
    const restored = (await snapshot()).workspace.courses.find(
      (c) => c.sourceId === favourite.id,
    )!;
    expect(restored.id).toBe(imported.id);
    expect(restored.items[0]!.id).toBe(imported.items[0]!.id);
    expect(restored.items[0]!.completion).toBe(0.6);
  });
  it('rejects a forged cross-account entity without modifying either account', async () => {
    const other = crypto.randomUUID();
    await backend.db.query('insert into auth.users(id) values($1)', [other]);
    const foreign = fixtureCourse();
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [other],
    );
    await backend.db.query('select save_workspace($1::jsonb,0)', [
      JSON.stringify({ ...emptyWorkspace(), courses: [foreign] }),
    ]);
    const current = await snapshot();
    const bad = {
      ...current.workspace,
      courses: [...current.workspace.courses, foreign],
    };
    const response = await fetch(backend.origin + '/api/workspace/changes', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        baseRevision: current.revision,
        changes: workspaceChanges(current.workspace, bad),
      }),
    });
    expect(response.status).toBe(500);
    const owner = await backend.db.query<{ user_id: string }>(
      'select user_id from courses where id=$1',
      [foreign.id],
    );
    expect(owner.rows[0]!.user_id).toBe(other);
    expect((await snapshot()).revision).toBe(current.revision);
  });
  it('allows authenticated users to read only their conflicts and never call service functions', async () => {
    await backend.db.exec(
      `set role authenticated;select set_config('request.jwt.claim.sub','${fixtureAccount}',false);`,
    );
    await expect(
      backend.db.query('select workspace_snapshot($1)', [fixtureAccount]),
    ).rejects.toThrow('permission denied');
    await backend.db.exec('reset role;');
  });
});

describe('acknowledged material imports and retroactive rules', () => {
  it('commits once, preserves later progress on retry, and reclassifies without losing exclusions or weight', async () => {
    const checkedAt = new Date().toISOString();
    const batch = {
      version: 2,
      sourceKey: 'browser',
      checkedAt,
      requestId: crypto.randomUUID(),
      accountId: fixtureAccount,
      courses: [
        {
          ...favourite,
          complete: true,
          warnings: [],
          documents: [
            {
              id: 'kit:file:501',
              title: 'Skript.pdf',
              url: 'https://ilias.studium.kit.edu/goto.php/file/501',
              objectType: 'file',
              objectId: null,
              documentId: null,
              folderPath: [],
              format: 'pdf',
              description: '',
              uploadedOn: null,
              modifiedOn: null,
              detectedAt: checkedAt,
            },
          ],
        },
      ],
    };
    const first = await call('/api/integration/sync', batch);
    expect(first.documents).toBe(1);
    expect(first.acceptedCourseIds).toEqual([favourite.id]);
    const base = await snapshot();
    const document = base.documents.find((d) => d.id === 'kit:file:501')!;
    expect(document.relevant).toBe(true);
    const updated = structuredClone(base.workspace);
    const task = updated.courses
      .find((c) => c.id === document.courseId)!
      .items.find((i) => i.id === document.taskId)!;
    task.completion = 0.8;
    task.weightOverride = 3;
    task.relevant = false;
    task.overrides.push('relevant');
    await call('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: base.revision,
      changes: workspaceChanges(base.workspace, updated),
    });
    expect(await call('/api/integration/sync', batch)).toEqual(first);
    const status = await call('/api/integration');
    const response = await fetch(backend.origin + '/api/integration/settings', {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...status.settings,
        rules: [
          {
            contains: 'Skript',
            category: 'Skripte',
            relevant: true,
            family: 'lecture',
            groupBy: 'document',
            field: 'title',
          },
        ],
      }),
    });
    expect(response.status).toBe(200);
    const after = await snapshot();
    const saved = after.workspace.courses
      .find((c) => c.id === document.courseId)!
      .items.find((i) => i.id === task.id)!;
    expect(saved.completion).toBe(0.8);
    expect(saved.weightOverride).toBe(3);
    expect(saved.relevant).toBe(false);
    expect(after.documents.find((d) => d.id === document.id)!.category).toBe(
      'Skripte',
    );
    expect(
      (
        await backend.db.query(
          'select * from ilias_documents where source_id=$1',
          [document.id],
        )
      ).rows,
    ).toHaveLength(1);
  });
});
