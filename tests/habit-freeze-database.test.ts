import { afterAll, beforeAll, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import {
  addDays,
  todayInBerlin,
  habitsSnapshotSchema,
  habitStreak,
  type HabitAction,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => {
  await backend?.close();
});
const today = todayInBerlin();
async function call(
  action?: HabitAction,
  requestId = crypto.randomUUID(),
  token = 'fixture-user',
) {
  const response = await fetch(backend.origin + '/api/habits', {
    method: action ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: action ? JSON.stringify({ requestId, action }) : undefined,
  });
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return habitsSnapshotSchema.parse(body);
}

it('freezes known behind days without the app open, preserves them across catch-up, program changes and opting out', async () => {
  const id = crypto.randomUUID();
  await call({
    type: 'program',
    program: { option: 'week-each', customDays: 7 },
  });
  await call({
    type: 'create',
    habit: {
      id,
      name: 'Optional exercise',
      color: 'teal',
      startDate: addDays(today, -10),
      hideWhenBehind: true,
    },
  });
  await backend.db.query(
    'update habits set freeze_checked_through=$1 where id=$2',
    [addDays(today, -3), id],
  );
  const course = fixtureCourse({
    startDate: addDays(today, -10),
    examDate: addDays(today, 10),
    ects: 6,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 6, weight: 1 } },
  });
  await backend.db.query(
    'insert into pace_history(user_id,day,captured_at,revision,courses,documents) values($1,$2,$3,1,$4::jsonb,$5::jsonb)',
    [
      fixtureAccount,
      addDays(today, -3),
      `${addDays(today, -3)}T12:00:00Z`,
      JSON.stringify([course]),
      '[]',
    ],
  );
  const snapshot = await call();
  const h = snapshot.habits.find((h) => h.id === id)!;
  expect(h.autoFrozenDays).toEqual([addDays(today, -2), addDays(today, -1)]);
  expect(h.freezeCheckedThrough).toBe(addDays(today, -1));
  expect((await call()).revision).toBe(snapshot.revision);
  const relaxed = await call({
    type: 'program',
    program: { option: 'days-each', customDays: 0 },
  });
  expect(relaxed.habits.find((h) => h.id === id)!.autoFrozenDays).toEqual(
    h.autoFrozenDays,
  );
  const disabled = await call({
    type: 'edit',
    habitId: id,
    fields: { hideWhenBehind: false },
  });
  expect(disabled.habits.find((h) => h.id === id)!.autoFrozenDays).toEqual(
    h.autoFrozenDays,
  );
  expect(
    habitStreak(
      { ...h, completedDays: [addDays(today, -3), today] },
      [],
      today,
    ),
  ).toMatchObject({ current: 2 });
  const enabled = await call({
    type: 'edit',
    habitId: id,
    fields: { hideWhenBehind: true },
  });
  expect(enabled.habits.find((h) => h.id === id)!.freezeCheckedThrough).toBe(
    addDays(today, -1),
  );
});

it('keeps checkbox changes idempotent and field-specific and restricts freezing RPCs to the service', async () => {
  const id = crypto.randomUUID();
  await call({
    type: 'create',
    habit: { id, name: 'Read', color: 'blue', startDate: today },
  });
  const request = crypto.randomUUID();
  const action: HabitAction = {
    type: 'edit',
    habitId: id,
    fields: { hideWhenBehind: true },
  };
  await call(action, request);
  await call({ type: 'edit', habitId: id, fields: { name: 'Read a book' } });
  const replay = await call(action, request);
  expect(replay.habits.find((h) => h.id === id)).toMatchObject({
    name: 'Read a book',
    hideWhenBehind: true,
  });
  const other = await call(undefined, crypto.randomUUID(), 'fixture-user-b');
  expect(other.habits).toEqual([]);
  expect(other.program).toBeNull();
  await expect(
    backend.db.query('select record_habit_freezes($1,$2,$3,$4::jsonb)', [
      fixtureAccount,
      replay.revision - 1,
      addDays(today, -1),
      '[]',
    ]),
  ).rejects.toThrow('habit_revision_conflict');
  await backend.db.exec(
    `set role authenticated;set request.jwt.claim.sub='${secondFixtureAccount}'`,
  );
  try {
    expect(
      (await backend.db.query('select * from habits where id=$1', [id])).rows,
    ).toEqual([]);
    await expect(
      backend.db.query('select habits_snapshot_v2($1)', [fixtureAccount]),
    ).rejects.toThrow('permission denied');
    await expect(
      backend.db.query('select record_habit_freezes($1,$2,$3,$4::jsonb)', [
        fixtureAccount,
        replay.revision,
        addDays(today, -1),
        '[]',
      ]),
    ).rejects.toThrow('permission denied');
  } finally {
    await backend.db.exec('reset role');
  }
});

it('applies the exact SQL Editor upgrade and replays it without changing habits or the selected program', async () => {
  const sql = await readFile(
    'supabase/manual/202611220003_habit_exam_freeze.sql',
    'utf8',
  );
  expect(sql.split('$bot_source$')[1]!.trim()).toBe(
    (
      await readFile(
        'supabase/migrations/202611220003_habit_exam_freeze.sql',
        'utf8',
      )
    ).trim(),
  );
  const instance = await startWorkspaceBackend();
  try {
    await instance.db
      .exec(`drop function record_habit_freezes(uuid,bigint,date,jsonb);drop function apply_habit_action_v2(uuid,uuid,jsonb);drop function habits_snapshot_v2(uuid);
   alter table habits drop column hide_when_behind,drop column auto_frozen_days,drop column freeze_checked_through;
   alter table habit_accounts drop column exam_program;
   create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);
   insert into supabase_migrations.schema_migrations values('202611220002');`);
    await instance.db.exec(sql);
    const action = {
      type: 'create',
      habit: {
        id: crypto.randomUUID(),
        name: 'Preserved',
        color: 'sage',
        startDate: today,
        hideWhenBehind: true,
      },
    };
    await instance.db.query('select apply_habit_action_v2($1,$2,$3::jsonb)', [
      fixtureAccount,
      crypto.randomUUID(),
      JSON.stringify(action),
    ]);
    const before = (
      await instance.db.query('select habits_snapshot_v2($1) as data', [
        fixtureAccount,
      ])
    ).rows;
    await instance.db.exec(sql);
    expect(
      (
        await instance.db.query('select habits_snapshot_v2($1) as data', [
          fixtureAccount,
        ])
      ).rows,
    ).toEqual(before);
    const legacy = (
      await instance.db.query<{ data: { habits: unknown[] } }>(
        'select habits_snapshot($1) as data',
        [fixtureAccount],
      )
    ).rows[0]!.data;
    expect(legacy.habits[0]).not.toHaveProperty('hideWhenBehind');
  } finally {
    await instance.close();
  }
}, 30000);
