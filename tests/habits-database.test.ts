import { afterAll, beforeAll, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import {
  habitsSnapshotSchema,
  habitStreak,
  todayInBerlin,
  addDays,
  type HabitAction,
} from '../packages/domain/src/index';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => {
  await backend?.close();
});
async function call(body?: unknown, token = 'fixture-user') {
  const response = await fetch(backend.origin + '/api/habits', {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const id = crypto.randomUUID();
const today = todayInBerlin();
const start = addDays(today, -5);
const create: HabitAction = {
  type: 'create',
  habit: { id, name: 'Reading', color: 'amber', startDate: start },
};
async function change(
  action: HabitAction,
  requestId = crypto.randomUUID(),
  token = 'fixture-user',
) {
  const result = await call({ requestId, action }, token);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return habitsSnapshotSchema.parse(result.body);
}
it('creates habits, persists inclusive vacation ranges and freezes streaks without counting vacation days', async () => {
  await change(create);
  await change({ type: 'completion', habitId: id, date: start, done: true });
  await change({
    type: 'completion',
    habitId: id,
    date: addDays(start, 1),
    done: true,
  });
  const snapshot = await change({
    type: 'vacation',
    start: addDays(start, 2),
    end: today,
    vacation: true,
  });
  expect(snapshot.vacationDays).toHaveLength(4);
  expect(
    habitStreak(snapshot.habits[0]!, snapshot.vacationDays, today),
  ).toMatchObject({ current: 2, best: 2, frozen: true });
  const removed = await change({
    type: 'vacation',
    start: addDays(start, 2),
    end: addDays(start, 2),
    vacation: false,
  });
  expect(
    habitStreak(removed.habits[0]!, removed.vacationDays, today).current,
  ).toBe(0);
});
it('deduplicates replays while keeping independent edits and current server values', async () => {
  const requestId = crypto.randomUUID();
  const action: HabitAction = {
    type: 'edit',
    habitId: id,
    fields: { name: 'Read daily' },
  };
  await change(action, requestId);
  const colored = await change({
    type: 'edit',
    habitId: id,
    fields: { color: 'violet' },
  });
  const replayed = await change(action, requestId);
  expect(replayed.revision).toBe(colored.revision);
  expect(replayed.habits[0]).toMatchObject({
    name: 'Read daily',
    color: 'violet',
  });
  const secondId = crypto.randomUUID();
  await change({
    type: 'create',
    habit: { id: secondId, name: 'Exercise', color: 'blue', startDate: today },
  });
  const completion: HabitAction = {
    type: 'completion',
    habitId: secondId,
    date: today,
    done: true,
  };
  await change(completion);
  await change({ type: 'delete', habitId: secondId });
  expect(
    (await change(completion)).habits.some((habit) => habit.id === secondId),
  ).toBe(false);
});
it('rejects invalid requests and protects another account’s habits and vacations', async () => {
  expect(
    habitsSnapshotSchema.parse((await call(undefined, 'fixture-user-b')).body)
      .habits,
  ).toEqual([]);
  const foreign = await change(
    { type: 'completion', habitId: id, date: today, done: true },
    undefined,
    'fixture-user-b',
  );
  expect(foreign.habits).toEqual([]);
  expect(
    (
      await call(
        { requestId: crypto.randomUUID(), action: create },
        'fixture-user-b',
      )
    ).status,
  ).toBe(400);
  for (const action of [
    { type: 'completion', habitId: id, date: addDays(today, 1), done: true },
    { type: 'vacation', start: today, end: addDays(today, -1), vacation: true },
    { type: 'vacation', start: '2026-02-30', end: today, vacation: true },
    { type: 'edit', habitId: id, fields: { name: '' } },
  ])
    expect(
      (await call({ requestId: crypto.randomUUID(), action })).status,
    ).toBe(400);
  expect((await fetch(backend.origin + '/api/habits')).status).toBe(401);
});
it('enforces owner isolation and denies direct client writes and service RPCs under authenticated RLS', async () => {
  await backend.db.exec('set role authenticated');
  try {
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [secondFixtureAccount],
    );
    expect((await backend.db.query('select * from habits')).rows).toEqual([]);
    expect(
      (await backend.db.query('select * from habit_vacations')).rows,
    ).toEqual([]);
    await expect(
      backend.db.query('select habits_snapshot($1)', [fixtureAccount]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      backend.db.query('delete from habits where id=$1', [id]),
    ).rejects.toThrow(/permission denied/);
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [fixtureAccount],
    );
    expect((await backend.db.query('select * from habits')).rows).toHaveLength(
      1,
    );
  } finally {
    await backend.db.exec('reset role');
  }
});
it('deletes only the chosen habit and cascades its checkmarks while retaining vacation settings', async () => {
  const before = habitsSnapshotSchema.parse((await call()).body);
  const after = await change({ type: 'delete', habitId: id });
  expect(after.habits).toEqual([]);
  expect(after.vacationDays).toEqual(before.vacationDays);
  expect(
    (
      await backend.db.query(
        'select * from habit_completions where habit_id=$1',
        [id],
      )
    ).rows,
  ).toEqual([]);
});
it('ships the canonical SQL Editor upgrade and applies it atomically before replaying without resetting habits', async () => {
  const sql = await readFile('supabase/manual/202611220002_habits.sql', 'utf8');
  expect(sql.split('$bot_source$')[1]!.trim()).toBe(
    (
      await readFile('supabase/migrations/202611220002_habits.sql', 'utf8')
    ).trim(),
  );
  const instance = await startWorkspaceBackend();
  try {
    await instance.db
      .exec(`drop function record_habit_freezes(uuid,bigint,date,jsonb);drop function apply_habit_action_v2(uuid,uuid,jsonb);drop function habits_snapshot_v2(uuid);
      drop function apply_habit_action(uuid,uuid,jsonb);drop function habits_snapshot(uuid);
      drop table habit_requests,habit_vacations,habit_completions,habits,habit_accounts;
      create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);
      insert into supabase_migrations.schema_migrations values('202611220001');`);
    await instance.db.exec(sql);
    await instance.db.query('select apply_habit_action($1,$2,$3::jsonb)', [
      fixtureAccount,
      crypto.randomUUID(),
      JSON.stringify(create),
    ]);
    const before = (
      await instance.db.query('select habits_snapshot($1) as data', [
        fixtureAccount,
      ])
    ).rows;
    await instance.db.exec(sql);
    expect(
      (
        await instance.db.query('select habits_snapshot($1) as data', [
          fixtureAccount,
        ])
      ).rows,
    ).toEqual(before);
  } finally {
    await instance.close();
  }
}, 30000);
