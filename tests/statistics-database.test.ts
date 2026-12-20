import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import {
  emptyWorkspace,
  workspaceChanges,
  paceHistoryPageSchema,
  type Workspace,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';
import { readFile } from 'node:fs/promises';

let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => {
  await backend.close();
});
async function call(path: string, body?: unknown, token = 'fixture-user') {
  const response = await fetch(backend.origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, data: await response.json() };
}
const course = fixtureCourse({
  ects: 6,
  items: [],
  categories: [],
  materialPlan: { lectures: { total: 10, completed: 2.5, weight: 2 } },
});
let workspace: Workspace;

it('captures the final transaction state, overwrites only the current Berlin day and preserves decimal progress', async () => {
  const initial = await call('/api/workspace');
  workspace = { ...emptyWorkspace(), courses: [course] };
  const request = {
    requestId: crypto.randomUUID(),
    baseRevision: initial.data.revision,
    changes: workspaceChanges(initial.data.workspace, workspace),
  };
  expect((await call('/api/workspace/changes', request)).response.status).toBe(
    200,
  );
  const first = await call('/api/statistics');
  expect(first.response.status).toBe(200);
  const page = paceHistoryPageSchema.parse(first.data);
  expect(page.entries).toHaveLength(1);
  expect(page.entries[0]!.courses[0]).toMatchObject({ actual: 0.25, ects: 6 });
  await backend.db.exec('begin');
  await backend.db.query(
    'update workspaces set revision=revision+1 where user_id=$1',
    [fixtureAccount],
  );
  await backend.db.query(
    'update courses set material_plan=$2::jsonb where user_id=$1',
    [
      fixtureAccount,
      JSON.stringify({ lectures: { total: 10, completed: 7.5, weight: 2 } }),
    ],
  );
  await backend.db.exec('commit');
  const latest = paceHistoryPageSchema.parse(
    (await call('/api/statistics')).data,
  );
  expect(latest.entries).toHaveLength(1);
  expect(latest.entries[0]!.courses[0]!.actual).toBe(0.75);
  // Replaying a request must not replay its earlier snapshot over later progress.
  await call('/api/workspace/changes', request);
  expect(
    paceHistoryPageSchema.parse((await call('/api/statistics')).data)
      .entries[0]!.courses[0]!.actual,
  ).toBe(0.75);
  await backend.db.exec('begin');
  await backend.db.query(
    'update workspaces set revision=revision+1 where user_id=$1',
    [fixtureAccount],
  );
  await backend.db.query(
    "update courses set material_plan='{}' where user_id=$1",
    [fixtureAccount],
  );
  await backend.db.exec('rollback');
  expect(
    paceHistoryPageSchema.parse((await call('/api/statistics')).data)
      .entries[0]!.courses[0]!.actual,
  ).toBe(0.75);
});

it('pages all known snapshots without returning another account and rejects invalid cursors', async () => {
  await backend.db.query(
    `insert into pace_history(user_id,day,captured_at,revision,courses,documents)
    select $1,day::date,day::date::timestamptz,1,$2::jsonb,'[]'::jsonb
    from generate_series('2026-01-01'::date,'2026-02-10'::date,'1 day') day`,
    [fixtureAccount, JSON.stringify([course])],
  );
  const first = paceHistoryPageSchema.parse(
    (await call('/api/statistics')).data,
  );
  expect(first.entries).toHaveLength(31);
  expect(first.nextBefore).not.toBeNull();
  const second = paceHistoryPageSchema.parse(
    (await call(`/api/statistics?before=${first.nextBefore}`)).data,
  );
  expect(second.entries).toHaveLength(11);
  expect(second.nextBefore).toBeNull();
  expect(
    new Set([...first.entries, ...second.entries].map((entry) => entry.date))
      .size,
  ).toBe(42);
  expect(
    paceHistoryPageSchema.parse(
      (await call('/api/statistics', undefined, 'fixture-user-b')).data,
    ).entries,
  ).toEqual([]);
  expect(
    (await call('/api/statistics?before=2026-02-30')).response.status,
  ).toBe(400);
  const noAuth = await fetch(backend.origin + '/api/statistics');
  expect(noAuth.status).toBe(401);
});

it('isolates history under RLS and denies direct client writes and history helper calls', async () => {
  await backend.db.exec('set role authenticated');
  try {
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [secondFixtureAccount],
    );
    expect((await backend.db.query('select * from pace_history')).rows).toEqual(
      [],
    );
    await expect(
      backend.db.query('select record_pace_history($1)', [fixtureAccount]),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      backend.db.query('select load_pace_history($1,null)', [fixtureAccount]),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      backend.db.query('delete from pace_history where user_id=$1', [
        fixtureAccount,
      ]),
    ).rejects.toThrow(/permission denied/i);
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [fixtureAccount],
    );
    expect(
      (await backend.db.query('select * from pace_history')).rows,
    ).toHaveLength(42);
  } finally {
    await backend.db.exec('reset role');
  }
});

it('captures imported documents written after the workspace update in the same transaction', async () => {
  const root = 'https://ilias.studium.kit.edu/goto.php/';
  expect(
    (
      await call(
        '/api/integration/discovery',
        {
          coverage: 'visible-only',
          scope: 'favorites',
          sourceFound: true,
          complete: true,
          courses: [
            { id: 'kit:crs:100', title: 'Analysis', url: root + 'crs/100' },
          ],
        },
        'fixture-user-b',
      )
    ).response.status,
  ).toBe(200);
  expect(
    (
      await call(
        '/api/integration/sync',
        {
          version: 2,
          sourceKey: 'browser',
          accountId: secondFixtureAccount,
          requestId: crypto.randomUUID(),
          checkedAt: '2026-01-16T12:00:00Z',
          courses: [
            {
              id: 'kit:crs:100',
              title: 'Analysis',
              url: root + 'crs/100',
              complete: true,
              warnings: [],
              documents: [
                {
                  id: 'kit:file:1',
                  title: 'Vorlesung 1.pdf',
                  url: root + 'file/1',
                  objectType: 'file',
                  objectId: null,
                  documentId: null,
                  folderPath: ['Vorlesungen'],
                  format: 'pdf',
                  description: '',
                  uploadedOn: '2026-01-01',
                  modifiedOn: null,
                  detectedAt: '2026-01-16T12:00:00Z',
                },
              ],
            },
          ],
        },
        'fixture-user-b',
      )
    ).response.status,
  ).toBe(200);
  const saved = (
    await backend.db.query<{ count: number }>(
      'select jsonb_array_length(documents) as count from pace_history where user_id=$1',
      [secondFixtureAccount],
    )
  ).rows;
  expect(saved).toEqual([{ count: 1 }]);
});

it('the SQL Editor bundle embeds the canonical migration and can be replayed without reseeding history', async () => {
  const sql = await readFile(
    'supabase/manual/202611160001_pace_history.sql',
    'utf8',
  );
  expect(sql.split('$bot_source$')[1]!.trim()).toBe(
    (
      await readFile(
        'supabase/migrations/202611160001_pace_history.sql',
        'utf8',
      )
    ).trim(),
  );
  const instance = await startWorkspaceBackend();
  try {
    await instance.db.exec(`drop trigger capture_pace_history on workspaces;
      drop function capture_pace_history();drop function record_pace_history(uuid);drop function load_pace_history(uuid,date);drop table pace_history;
      create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);
      insert into supabase_migrations.schema_migrations values('202611010001');`);
    await instance.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [fixtureAccount],
    );
    await instance.db.query('select save_workspace($1::jsonb,0)', [
      JSON.stringify({ ...emptyWorkspace(), courses: [course] }),
    ]);
    await instance.db.exec(sql);
    const baseline = (await instance.db.query('select * from pace_history'))
      .rows;
    expect(baseline).toHaveLength(1);
    await instance.db.exec(sql);
    expect(
      (await instance.db.query('select * from pace_history')).rows,
    ).toEqual(baseline);
    expect(
      (
        await instance.db.query(
          "select version from supabase_migrations.schema_migrations where version='202611160001'",
        )
      ).rows,
    ).toHaveLength(1);
  } finally {
    await instance.close();
  }
});
