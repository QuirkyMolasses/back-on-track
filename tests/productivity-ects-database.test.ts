import { beforeAll, afterAll, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import {
  emptyWorkspace,
  workspaceChanges,
  pomodoroSnapshotSchema,
  productivityDays,
  type Workspace,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => {
  await backend?.close();
});
async function api(path: string, body?: unknown, token = 'fixture-user') {
  const response = await fetch(backend.origin + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(200);
  return data;
}
async function save(workspace: Workspace, token = 'fixture-user') {
  const previous = await api('/api/workspace', undefined, token);
  const request = {
    requestId: crypto.randomUUID(),
    baseRevision: previous.revision,
    changes: workspaceChanges(previous.workspace, workspace),
  };
  await api('/api/workspace/changes', request, token);
  return request;
}
const snapshot = async () =>
  pomodoroSnapshotSchema.parse(await api('/api/pomodoro'));

it('retains old raw events and study intervals, starts a new unit boundary, and flags legacy writes after activation', async () => {
  const oldDate = '2026-01-02T12:00:00Z';
  await backend.db.query(
    'insert into pomodoro_accounts(user_id,tracking_started_at) values($1,$2)',
    [fixtureAccount, oldDate],
  );
  const oldRequest = crypto.randomUUID();
  await backend.db.query(
    'insert into completed_work_events(user_id,request_id,recorded_at,weight) values($1,$2,$3,1000000)',
    [fixtureAccount, oldRequest, oldDate],
  );
  const id = crypto.randomUUID(),
    start = Date.parse(oldDate);
  await backend.db.query(
    'insert into study_intervals(user_id,id,started_ms,ended_ms) values($1,$2,$3,$4)',
    [fixtureAccount, id, start, start + 600000],
  );
  const normalized = await snapshot();
  expect(normalized.workUnit).toBe('ects');
  expect(normalized.productivityStartedAt).toBeGreaterThan(start);
  expect(normalized.work).toEqual([]);
  expect(normalized.intervals[0]).toMatchObject({
    id,
    start,
    end: start + 600000,
  });
  const raw = (
    await backend.db.query<{ data: { work: { weight: number }[] } }>(
      'select pomodoro_snapshot($1) as data',
      [fixtureAccount],
    )
  ).rows[0]!.data;
  expect(raw.work[0]!.weight).toBe(1000000);
  expect(
    (
      await backend.db.query(
        'select unit,weight from completed_work_events where request_id=$1',
        [oldRequest],
      )
    ).rows[0],
  ).toEqual({ unit: 'raw', weight: '1000000' });
  await backend.db.query(
    'insert into completed_work_events(user_id,request_id,weight) values($1,$2,99)',
    [fixtureAccount, crypto.randomUUID()],
  );
  const legacyAfterActivation = await snapshot();
  expect(legacyAfterActivation.work).toEqual([
    expect.objectContaining({ weight: 0, incomplete: true }),
  ]);
});

it('records normalized ECTS output atomically and idempotently with material and ECTS edits excluded', async () => {
  const small = fixtureCourse({
    ects: 6,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 0, weight: 1 } },
  });
  const large = fixtureCourse({
    ects: 6,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 1000, completed: 0, weight: 1000 } },
  });
  const workspace = { ...emptyWorkspace(), courses: [small, large] };
  await save(workspace);
  const before = (await snapshot()).work.reduce(
    (sum, row) => sum + row.weight,
    0,
  );
  small.materialPlan!.lectures!.completed = 10;
  const request = await save(workspace);
  await api('/api/workspace/changes', request);
  expect(
    (await snapshot()).work.reduce((sum, row) => sum + row.weight, 0) - before,
  ).toBeCloseTo(6);
  large.materialPlan!.lectures!.completed = 1000;
  await save(workspace);
  expect(
    (await snapshot()).work.reduce((sum, row) => sum + row.weight, 0) - before,
  ).toBeCloseTo(12);
  large.materialPlan!.lectures!.weight = 10000;
  large.ects = 12;
  await save(workspace);
  expect(
    (await snapshot()).work.reduce((sum, row) => sum + row.weight, 0) - before,
  ).toBeCloseTo(12);
  const saved = (
    await backend.db.query(
      'select weight,unit from completed_work_events where request_id=$1',
      [request.requestId],
    )
  ).rows;
  expect(saved).toEqual([{ weight: '6', unit: 'ects' }]);
});

it('records unmeasured completion when ECTS are absent and keeps other accounts and new RPCs isolated', async () => {
  const course = fixtureCourse({
    ects: null,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 0, weight: 3 } },
  });
  const workspace = { ...emptyWorkspace(), courses: [course] };
  await save(workspace, 'fixture-user-b');
  course.materialPlan!.lectures!.completed = 5;
  await save(workspace, 'fixture-user-b');
  const response = pomodoroSnapshotSchema.parse(
    await api('/api/pomodoro', undefined, 'fixture-user-b'),
  );
  expect(response.work).toEqual([
    expect.objectContaining({ weight: 0, incomplete: true }),
  ]);
  const date = response.work[0]!.date;
  const tomorrow = new Date(Date.parse(date + 'T12:00:00Z') + 86400000)
    .toISOString()
    .slice(0, 10);
  expect(productivityDays(response, tomorrow).at(-1)).toMatchObject({
    weight: null,
    ratio: null,
    complete: false,
    reason: 'missing-ects',
  });
  await backend.db.exec(
    `set role authenticated;set request.jwt.claim.sub='${secondFixtureAccount}'`,
  );
  try {
    expect(
      (
        await backend.db.query(
          'select * from completed_work_events where user_id=$1',
          [fixtureAccount],
        )
      ).rows,
    ).toEqual([]);
    await expect(
      backend.db.query('select pomodoro_snapshot_ects($1)', [fixtureAccount]),
    ).rejects.toThrow('permission denied');
  } finally {
    await backend.db.exec('reset role');
  }
});

it('ships an exact, replay-safe SQL Editor migration that preserves legacy data', async () => {
  const sql = await readFile(
    'supabase/manual/202611230001_productivity_ects.sql',
    'utf8',
  );
  expect(sql.split('$bot_source$')[1]!.trim()).toBe(
    (
      await readFile(
        'supabase/migrations/202611230001_productivity_ects.sql',
        'utf8',
      )
    ).trim(),
  );
  const instance = await startWorkspaceBackend();
  try {
    await instance.db
      .exec(`drop function pomodoro_snapshot_ects(uuid);drop function commit_workspace_with_ects(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric,boolean);
   alter table completed_work_events drop column unit,drop column incomplete;alter table pomodoro_accounts drop column productivity_started_at;
   create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);
   insert into supabase_migrations.schema_migrations values('202611220003');`);
    await instance.db.query(
      'insert into pomodoro_accounts(user_id) values($1)',
      [fixtureAccount],
    );
    await instance.db.query(
      'insert into completed_work_events(user_id,request_id,weight) values($1,$2,99999)',
      [fixtureAccount, crypto.randomUUID()],
    );
    await instance.db.exec(sql);
    const first = (
      await instance.db.query('select pomodoro_snapshot_ects($1) as data', [
        fixtureAccount,
      ])
    ).rows;
    await instance.db.exec(sql);
    expect(
      (
        await instance.db.query('select pomodoro_snapshot_ects($1) as data', [
          fixtureAccount,
        ])
      ).rows,
    ).toEqual(first);
    expect(
      (await instance.db.query('select weight,unit from completed_work_events'))
        .rows,
    ).toEqual([{ weight: '99999', unit: 'raw' }]);
  } finally {
    await instance.close();
  }
}, 30000);
