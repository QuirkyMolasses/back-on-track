import { beforeAll, afterAll, expect, it } from 'vitest';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import {
  emptyWorkspace,
  workspaceChanges,
  changePomodoro,
  freshPomodoro,
  pomodoroSnapshotSchema,
  studyTimeByDay,
  type PomodoroSnapshot,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';
import { readFile } from 'node:fs/promises';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => backend.close());
async function call(path: string, body?: unknown, token = 'fixture-user') {
  const r = await fetch(backend.origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
const get = async (token = 'fixture-user') =>
  pomodoroSnapshotSchema.parse(
    (await call('/api/pomodoro', undefined, token)).body,
  );
it('shares one online account timer with revision guards, explicit takeover and idempotent commands', async () => {
  const device = crypto.randomUUID(),
    other = crypto.randomUUID();
  let snapshot = await get();
  const state = changePomodoro(freshPomodoro(), 'start', Date.now()).state;
  const command = {
    requestId: crypto.randomUUID(),
    expectedRevision: snapshot.revision,
    deviceId: device,
    state,
    takeover: false,
  };
  const first = await call('/api/pomodoro', command);
  expect(first.status).toBe(200);
  snapshot = pomodoroSnapshotSchema.parse(first.body);
  expect(snapshot.ownerDevice).toBe(device);
  expect((await call('/api/pomodoro', command)).body.revision).toBe(
    snapshot.revision,
  );
  expect(
    (
      await call('/api/pomodoro', {
        ...command,
        requestId: crypto.randomUUID(),
        deviceId: other,
        expectedRevision: snapshot.revision,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await call('/api/pomodoro', {
        ...command,
        requestId: crypto.randomUUID(),
        deviceId: other,
        expectedRevision: snapshot.revision,
        takeover: true,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call('/api/pomodoro', {
        ...command,
        requestId: crypto.randomUUID(),
      })
    ).status,
  ).toBe(409);
  expect((await get('fixture-user-b')).state).toBeNull();
});
it('preserves checkpoint retries and overlap without exposing records across accounts', async () => {
  const end = Date.now() - 1000;
  const interval = {
    id: crypto.randomUUID(),
    start: end - 600_000,
    end: end - 300_000,
  };
  expect(
    (await call('/api/pomodoro/intervals', { intervals: [interval] })).status,
  ).toBe(200);
  const final = { ...interval, end };
  await call('/api/pomodoro/intervals', {
    intervals: [
      final,
      { id: crypto.randomUUID(), start: end - 300_000, end: end + 1000 },
    ],
  });
  await call('/api/pomodoro/intervals', { intervals: [interval] });
  const snapshot = await get();
  expect(snapshot.intervals.find((v) => v.id === interval.id)!.end).toBe(end);
  expect(
    studyTimeByDay(snapshot.intervals).reduce((s, v) => s + v.seconds, 0),
  ).toBe(601);
  expect((await get('fixture-user-b')).intervals).toEqual([]);
  expect(
    (
      await call('/api/pomodoro/intervals', {
        intervals: [{ ...final, start: final.start + 1 }],
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call('/api/pomodoro/intervals', {
        intervals: [
          {
            id: crypto.randomUUID(),
            start: end + 1000_000,
            end: end + 1001_000,
          },
        ],
      })
    ).status,
  ).toBe(400);
});

it('only allows the owning online device to claim a phase sound once', async () => {
  const snapshot = await get();
  const phaseId = crypto.randomUUID();
  const request = { deviceId: snapshot.ownerDevice!, phaseId };
  expect(
    (
      await call('/api/pomodoro/alert', {
        ...request,
        deviceId: crypto.randomUUID(),
      })
    ).body.claimed,
  ).toBe(false);
  expect((await call('/api/pomodoro/alert', request)).body.claimed).toBe(true);
  expect((await call('/api/pomodoro/alert', request)).body.claimed).toBe(false);
});
it('syncs material effort once per sample and keeps it scoped to the account', async () => {
  const sample = {
    id: crypto.randomUUID(),
    courseId: crypto.randomUUID(),
    kind: 'worksheets',
    at: Date.now(),
    milliseconds: 150_000,
    units: 1.5,
    assignedWork: 3,
  };
  const upload = { intervals: [], effort: [sample] };
  expect((await call('/api/pomodoro/intervals', upload)).status).toBe(200);
  expect((await call('/api/pomodoro/intervals', upload)).status).toBe(200);
  expect((await get()).effort).toEqual([sample]);
  expect((await get('fixture-user-b')).effort).toEqual([]);
  expect(
    (
      await call('/api/pomodoro/intervals', {
        intervals: [],
        effort: [{ ...sample, id: crypto.randomUUID(), units: 0 }],
      })
    ).status,
  ).toBe(400);
});
it('atomically records signed completion deltas exactly once and ignores weight/metadata edits', async () => {
  const initial = await call('/api/workspace');
  const course = fixtureCourse({
    ects: 6,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 2, weight: 3 } },
  });
  let workspace = { ...emptyWorkspace(), courses: [course] };
  const save = async (
    next: typeof workspace,
    requestId = crypto.randomUUID(),
  ) => {
    const state = (await call('/api/workspace')).body;
    const request = {
      requestId,
      baseRevision: state.revision,
      changes: workspaceChanges(state.workspace, next),
    };
    const response = await call('/api/workspace/changes', request);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return request;
  };
  expect(initial.status).toBe(200);
  await save(workspace);
  const next = structuredClone(workspace);
  next.courses[0]!.materialPlan!.lectures!.completed = 5.5;
  const request = await save(next);
  await call('/api/workspace/changes', request);
  const total = (s: PomodoroSnapshot) =>
    s.work.reduce((sum, row) => sum + row.weight, 0);
  expect(total(await get())).toBeCloseTo(2.1);
  workspace = structuredClone(next);
  workspace.courses[0]!.materialPlan!.lectures!.weight = 5;
  await save(workspace);
  expect(total(await get())).toBeCloseTo(2.1);
  workspace.courses[0]!.materialPlan!.lectures!.completed = 4;
  await save(workspace);
  expect(total(await get())).toBeCloseTo(1.2);
  const statistics = (await call('/api/statistics')).body;
  expect(statistics.study.work).toEqual((await get()).work);
  await backend.db.exec('begin');
  await backend.db.query(
    'insert into completed_work_events(user_id,request_id,weight) values($1,$2,99)',
    [fixtureAccount, crypto.randomUUID()],
  );
  await backend.db.exec('rollback');
  expect(total(await get())).toBeCloseTo(1.2);
});
it('isolates tables with RLS and restricts timer writes and RPCs to the backend', async () => {
  await backend.db.exec('set role authenticated');
  try {
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [secondFixtureAccount],
    );
    for (const table of [
      'study_intervals',
      'completed_work_events',
      'study_effort_samples',
    ])
      expect((await backend.db.query(`select * from ${table}`)).rows).toEqual(
        [],
      );
    await expect(
      backend.db.query('select pomodoro_snapshot($1)', [fixtureAccount]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      backend.db.query('delete from study_intervals where user_id=$1', [
        fixtureAccount,
      ]),
    ).rejects.toThrow(/permission denied/);
  } finally {
    await backend.db.exec('reset role');
  }
  expect((await fetch(backend.origin + '/api/pomodoro')).status).toBe(401);
});
it('ships a replay-safe SQL Editor bundle with the exact canonical migration', async () => {
  const sql = await readFile(
    'supabase/manual/202611220001_pomodoro.sql',
    'utf8',
  );
  expect(sql.split('$bot_source$')[1]!.trim()).toBe(
    (
      await readFile('supabase/migrations/202611220001_pomodoro.sql', 'utf8')
    ).trim(),
  );
  await backend.db.exec(
    "create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);insert into supabase_migrations.schema_migrations values('202611160001'),('202611220001');",
  );
  const before = await get();
  await backend.db.exec(sql);
  await backend.db.exec(sql);
  expect(await get()).toEqual(before);
});

it('applies the SQL Editor upgrade to the predecessor schema and records it atomically', async () => {
  const instance = await startWorkspaceBackend();
  try {
    await instance.db.exec(`drop function claim_pomodoro_alert(uuid,uuid,uuid);
      drop function commit_workspace_with_work(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric);
      drop function save_study_intervals(uuid,jsonb);drop function save_pomodoro(uuid,bigint,uuid,uuid,jsonb,boolean);drop function pomodoro_snapshot(uuid);
      drop table study_effort_samples,pomodoro_alerts,completed_work_events,study_intervals,pomodoro_accounts;
      create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);
      insert into supabase_migrations.schema_migrations values('202611160001');`);
    const sql = await readFile(
      'supabase/manual/202611220001_pomodoro.sql',
      'utf8',
    );
    await instance.db.exec(sql);
    expect(
      (
        await instance.db.query(
          "select version from supabase_migrations.schema_migrations where version='202611220001'",
        )
      ).rows,
    ).toHaveLength(1);
    const first = (
      await instance.db.query<{ data: PomodoroSnapshot }>(
        'select pomodoro_snapshot($1) as data',
        [fixtureAccount],
      )
    ).rows[0]!.data;
    await instance.db.exec(sql);
    const second = (
      await instance.db.query<{ data: PomodoroSnapshot }>(
        'select pomodoro_snapshot($1) as data',
        [fixtureAccount],
      )
    ).rows[0]!.data;
    expect(second).toEqual(first);
  } finally {
    await instance.close();
  }
}, 30000);
