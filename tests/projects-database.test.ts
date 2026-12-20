import { expect, it } from 'vitest';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import {
  setupFitnessProject,
  workspaceChanges,
  workspaceSnapshotSchema,
  type ManualProcess,
  type Project,
  type Workspace,
  type WorkspaceSnapshot,
} from '../packages/domain/src/index';
import { fixtureAccount, startWorkspaceBackend } from './e2e/workspace-backend';

it('syncs independent project edits and preserves projects through legacy and private workspace saves', async () => {
  const backend = await startWorkspaceBackend();
  async function request(changes?: {
    before: WorkspaceSnapshot;
    after: Workspace;
  }) {
    const response = await fetch(
      backend.origin + (changes ? '/api/workspace/changes' : '/api/workspace'),
      {
        method: changes ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer fixture-user',
          'Content-Type': 'application/json',
        },
        body:
          changes &&
          JSON.stringify({
            requestId: crypto.randomUUID(),
            baseRevision: changes.before.revision,
            changes: workspaceChanges(changes.before.workspace, changes.after),
          }),
      },
    );
    const result = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(200);
    return workspaceSnapshotSchema.parse(result);
  }
  try {
    const before = await request();
    const project: Project = {
      id: crypto.randomUUID(),
      name: 'Portfolio',
      dates: { startDate: '2026-04-01', deadline: '2026-04-20' },
      deliverables: [
        {
          id: crypto.randomUUID(),
          title: 'Review',
          weight: 2,
          completedOn: null,
        },
      ],
    };
    const created = await request({
      before,
      after: { ...before.workspace, projects: [project] },
    });
    expect(created.workspace.projects).toEqual([project]);
    const completed = structuredClone(project);
    completed.deliverables[0]!.completedOn = '2026-04-08';
    await request({
      before: created,
      after: { ...created.workspace, projects: [completed] },
    });
    const merged = await request({
      before: created,
      after: {
        ...created.workspace,
        projects: [{ ...project, dates: { ...project.dates, deadline: null } }],
      },
    });
    expect(merged.conflicts).toEqual([]);
    completed.dates.deadline = null;
    expect(merged.workspace.projects).toEqual([completed]);

    const legacy = { ...merged.workspace };
    delete legacy.projects;
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [fixtureAccount],
    );
    await backend.db.query('select save_workspace($1::jsonb,$2)', [
      JSON.stringify(legacy),
      merged.revision,
    ]);
    const retained = await request();
    expect(retained.workspace.projects).toEqual([completed]);

    const exported = await backend.db.query<{ database: unknown }>(
      "select private_legacy_export($1)->'database' as database",
      [fixtureAccount],
    );
    const db = new PrivateContentDatabase(
      fixtureAccount,
      exported.rows[0]!.database,
    );
    db.saveWorkspace(legacy, retained.revision);
    expect(db.snapshot().workspace.projects).toEqual([completed]);
    db.saveWorkspace({ ...legacy, projects: [] }, retained.revision + 1);
    expect(db.snapshot().workspace.projects).toBeUndefined();

    const deleted = await request({
      before: retained,
      after: { ...retained.workspace, projects: [] },
    });
    expect(deleted.workspace.projects ?? []).toEqual([]);

    const process: ManualProcess = {
      id: crypto.randomUUID(),
      kind: 'manual',
      name: 'Practice',
      unit: 'sessions',
      startDate: '2026-04-01',
      initialTarget: 7,
      targets: {},
      entries: { '2026-04-08': 2 },
    };
    const setup = setupFitnessProject(deleted.workspace, '2026-04-01');
    const saved = await request({
      before: deleted,
      after: {
        ...setup,
        processes: [...setup.processes!, process],
        projects: [
          ...setup.projects!,
          {
            ...project,
            links: [{ kind: 'process', id: process.id, weight: 2 }],
          },
        ],
      },
    });
    const retry = await request({ before: deleted, after: setup });
    expect(retry.workspace).toEqual(saved.workspace);
    expect(retry.conflicts).toEqual([]);
    expect(retry.workspace.projects).toHaveLength(2);
    expect(retry.workspace.processes).toHaveLength(4);
    const exportWithProcesses = await backend.db.query<{ database: unknown }>(
      "select private_legacy_export($1)->'database' as database",
      [fixtureAccount],
    );
    const privateDb = new PrivateContentDatabase(
      fixtureAccount,
      exportWithProcesses.rows[0]!.database,
    );
    expect(privateDb.snapshot().workspace.projects).toEqual(
      saved.workspace.projects,
    );
    expect(privateDb.snapshot().workspace.processes).toEqual(
      saved.workspace.processes,
    );
    const updated = await request({
      before: retry,
      after: {
        ...retry.workspace,
        processes: retry.workspace.processes!.map((p) =>
          p.id === process.id
            ? { ...process, entries: { ...process.entries, '2026-04-09': 3 } }
            : p,
        ),
      },
    });
    expect(
      updated.workspace.processes?.find((p) => p.id === process.id),
    ).toMatchObject({
      entries: { '2026-04-08': 2, '2026-04-09': 3 },
    });
  } finally {
    await backend.close();
  }
}, 30000);
