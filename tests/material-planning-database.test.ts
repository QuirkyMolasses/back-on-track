import { expect, it } from 'vitest';
import { startWorkspaceBackend, fixtureAccount } from './e2e/workspace-backend';
import {
  emptyWorkspace,
  workspaceChanges,
  workspaceSnapshotSchema,
  coursePace,
  observedMaterialSummary,
  materialSummary,
  materialCompletion,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

it('persists fractional completion, totals and ECTS atomically, retains them for old saves and archives, and isolates accounts', async () => {
  const backend = await startWorkspaceBackend();
  async function call(path: string, body?: unknown, token = 'fixture-user') {
    const response = await fetch(backend.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  const snapshot = async () =>
    workspaceSnapshotSchema.parse(await call('/api/workspace'));
  try {
    const c = fixtureCourse({
      items: [],
      categories: [],
      ects: 6,
      mode: 'track',
      materialPlan: {
        trackDeadline: '2026-01-31',
        lectures: { total: 12, completed: 4.25, weight: 2 },
      },
    });
    const initial = await snapshot();
    await call('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: initial.revision,
      changes: workspaceChanges(initial.workspace, {
        ...emptyWorkspace(),
        courses: [c],
      }),
    });
    const saved = await snapshot();
    expect(saved.workspace.courses[0]).toMatchObject({
      ects: 6,
      materialPlan: c.materialPlan,
    });
    expect(
      workspaceSnapshotSchema.parse(
        await call('/api/workspace', undefined, 'fixture-user-b'),
      ).workspace.courses,
    ).toEqual([]);
    const a = structuredClone(saved.workspace),
      b = structuredClone(saved.workspace),
      d = structuredClone(saved.workspace),
      e = structuredClone(saved.workspace);
    a.courses[0]!.ects = 9;
    b.courses[0]!.materialPlan!.lectures!.total = 20;
    d.courses[0]!.materialPlan!.trackDeadline = '2026-02-10';
    e.courses[0]!.materialPlan!.lectures!.completed = 4.75;
    for (const after of [a, b, d, e])
      await call('/api/workspace/changes', {
        requestId: crypto.randomUUID(),
        baseRevision: saved.revision,
        changes: workspaceChanges(saved.workspace, after),
      });
    const merged = await snapshot();
    expect(merged.conflicts).toEqual([]);
    expect(merged.workspace.courses[0]).toMatchObject({
      ects: 9,
      materialPlan: {
        trackDeadline: '2026-02-10',
        lectures: { total: 20, completed: 4.75, weight: 2 },
      },
    });
    const old = structuredClone(merged.workspace);
    delete old.courses[0]!.ects;
    delete old.courses[0]!.materialPlan;
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [fixtureAccount],
    );
    await backend.db.query('select save_workspace($1::jsonb,$2)', [
      JSON.stringify(old),
      merged.revision,
    ]);
    const retained = await snapshot();
    expect(retained.workspace.courses[0]!.materialPlan!.trackDeadline).toBe(
      '2026-02-10',
    );
    expect(retained.workspace.courses[0]!.ects).toBe(9);
    expect(retained.workspace.courses[0]!.materialPlan!.lectures!.total).toBe(
      20,
    );
    expect(retained.workspace.courses[0]!.materialPlan!.lectures!.weight).toBe(
      2,
    );
    await call('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: retained.revision,
      changes: workspaceChanges(retained.workspace, {
        ...retained.workspace,
        courses: [],
      }),
    });
    const archived = await snapshot();
    expect(archived.archive[0]!.course).toMatchObject({
      ects: 9,
      materialPlan: {
        trackDeadline: '2026-02-10',
        lectures: { total: 20, completed: 4.75, weight: 2 },
      },
    });
    await call('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: archived.revision,
      changes: workspaceChanges(archived.workspace, {
        ...archived.workspace,
        courses: [archived.archive[0]!.course],
      }),
    });
    expect((await snapshot()).workspace.courses[0]!.ects).toBe(9);
  } finally {
    await backend.close();
  }
}, 30000);

it('real learning sync updates observed totals without overwriting manually entered totals, completed counts or ECTS', async () => {
  const backend = await startWorkspaceBackend();
  const root = 'https://ilias.studium.kit.edu/goto.php/';
  async function call(path: string, body?: unknown) {
    const response = await fetch(backend.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  const sync = (count: number) =>
    call('/api/integration/sync', {
      version: 2,
      sourceKey: 'browser',
      accountId: fixtureAccount,
      requestId: crypto.randomUUID(),
      checkedAt: '2026-01-16T12:00:00Z',
      courses: [
        {
          id: 'kit:crs:100',
          title: 'Analysis',
          url: root + 'crs/100',
          complete: true,
          warnings: [],
          documents: Array.from({ length: count }, (_, i) => ({
            id: `kit:file:${i + 1}`,
            title: `Vorlesung ${i + 1}.pdf`,
            url: root + `file/${i + 1}`,
            objectType: 'file',
            objectId: null,
            documentId: null,
            folderPath: ['Vorlesungen'],
            format: 'pdf',
            description: '',
            uploadedOn: '2026-01-01',
            modifiedOn: null,
            detectedAt: '2026-01-16T12:00:00Z',
          })),
        },
      ],
    });
  try {
    await call('/api/integration/discovery', {
      coverage: 'visible-only',
      scope: 'favorites',
      sourceFound: true,
      complete: true,
      courses: [
        { id: 'kit:crs:100', title: 'Analysis', url: root + 'crs/100' },
      ],
    });
    await sync(1);
    const before = workspaceSnapshotSchema.parse(await call('/api/workspace'));
    const after = structuredClone(before.workspace);
    Object.assign(after.courses[0]!, {
      ects: 9,
      startDate: '2026-01-01',
      examDate: '2026-01-31',
      bufferDays: 0,
      mode: 'track',
      materialPlan: {
        trackDeadline: '2026-01-31',
        lectures: { total: 10, completed: 6.25, weight: 3 },
      },
    });
    await call('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: before.revision,
      changes: workspaceChanges(before.workspace, after),
    });
    await sync(2);
    const saved = workspaceSnapshotSchema.parse(await call('/api/workspace'));
    const course = saved.workspace.courses[0]!;
    expect(course.ects).toBe(9);
    expect(course.materialPlan!.trackDeadline).toBe('2026-01-31');
    expect(course.materialPlan!.lectures!.weight).toBe(3);
    expect(
      observedMaterialSummary(course, saved.documents).counts.lectures,
    ).toBe(2);
    expect(materialSummary(course, saved.documents).counts.lectures).toBe(10);
    expect(materialCompletion(course, saved.documents).completed.lectures).toBe(
      6.25,
    );
    expect(coursePace(course, '2026-01-16', saved.documents).days).toBeCloseTo(
      3.75,
    );
  } finally {
    await backend.close();
  }
}, 30000);
