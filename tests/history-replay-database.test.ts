import { beforeAll, afterAll, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import { fixtureCourse } from './helpers';
import {
  paceHistoryPageSchema,
  dailyReplayedWork,
  productivityDays,
  addDays,
} from '../packages/domain/src/index';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => {
  await backend?.close();
});
async function page(before?: string, token = 'fixture-user') {
  const response = await fetch(
    backend.origin + '/api/statistics' + (before ? '?before=' + before : ''),
    { headers: { Authorization: 'Bearer ' + token } },
  );
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return paceHistoryPageSchema.parse(body);
}
it('rebuilds from saved daily inputs across page boundaries and ignores incorrect old output totals', async () => {
  const course = fixtureCourse({
    ects: 6,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 100, completed: 0, weight: 1000 } },
  });
  for (let index = 0; index < 48; index++) {
    const date = addDays('2026-01-01', index);
    const state = {
      ...course,
      materialPlan: {
        lectures: {
          total: 100,
          completed: index,
          weight: index % 2 ? 1000 : 1,
        },
      },
    };
    await backend.db.query(
      'insert into pace_history(user_id,day,captured_at,revision,courses,documents) values($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
      [
        fixtureAccount,
        date,
        date + 'T18:00:00Z',
        index + 1,
        JSON.stringify([state]),
        '[]',
      ],
    );
  }
  await backend.db.query(
    "insert into pomodoro_accounts(user_id,tracking_started_at,productivity_started_at) values($1,'2026-01-01T12:00:00Z','2026-02-10T12:00:00Z')",
    [fixtureAccount],
  );
  await backend.db.query(
    "insert into completed_work_events(user_id,request_id,recorded_at,weight,unit) values($1,$2,'2026-01-02T18:00:00Z',1000000,'raw')",
    [fixtureAccount, crypto.randomUUID()],
  );
  const start = Date.parse('2026-01-02T12:00:00Z');
  await backend.db.query(
    'insert into study_intervals(user_id,id,started_ms,ended_ms) values($1,$2,$3,$4)',
    [fixtureAccount, crypto.randomUUID(), start, start + 900000],
  );
  const originals = (
    await backend.db.query('select * from pace_history order by day')
  ).rows;
  const first = await page(),
    second = await page(first.nextBefore!);
  expect(first.entries).toHaveLength(31);
  expect(second.entries).toHaveLength(17);
  expect(first.entries.at(-1)!.recalculatedWork!.weight).toBeCloseTo(0.06);
  const all = [...first.entries, ...second.entries].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  expect(all[0]!.recalculatedWork).toEqual({
    weight: null,
    reason: 'baseline',
  });
  all
    .slice(1)
    .forEach((entry) =>
      expect(entry.recalculatedWork!.weight).toBeCloseTo(0.06),
    );
  const days = productivityDays(
    first.study!,
    '2026-02-18',
    dailyReplayedWork(all, '2026-02-18'),
  );
  expect(days[1]).toMatchObject({ studySeconds: 900, complete: true });
  expect(days[1]!.ratio).toBeCloseTo(0.24);
  expect(
    (await backend.db.query('select * from pace_history order by day')).rows,
  ).toEqual(originals);
  // Changing an original input is reflected on the next read, without replaying stale totals.
  await backend.db.query(
    "update pace_history set courses=jsonb_set(courses,'{0,materialPlan,lectures,completed}','80') where user_id=$1 and day='2026-01-31'",
    [fixtureAccount],
  );
  const refreshed = await page();
  expect(
    refreshed.entries.find((entry) => entry.date === '2026-01-31')!
      .recalculatedWork!.weight,
  ).toBeCloseTo(3.06);
  expect(
    refreshed.entries.find((entry) => entry.date === '2026-02-01')!
      .recalculatedWork!.weight,
  ).toBeCloseTo(-2.94);
});
it('keeps replay account-scoped and denies direct authenticated execution', async () => {
  expect((await page(undefined, 'fixture-user-b')).entries).toEqual([]);
  await backend.db.exec(
    `set role authenticated;set request.jwt.claim.sub='${secondFixtureAccount}'`,
  );
  try {
    await expect(
      backend.db.query('select load_pace_history_replay($1,null)', [
        fixtureAccount,
      ]),
    ).rejects.toThrow('permission denied');
  } finally {
    await backend.db.exec('reset role');
  }
});
it('applies and replays the exact manual migration without changing saved history', async () => {
  const sql = await readFile(
    'supabase/manual/202611250001_replay_history.sql',
    'utf8',
  );
  expect(sql.split('$bot_source$')[1]!.trim()).toBe(
    (
      await readFile(
        'supabase/migrations/202611250001_replay_history.sql',
        'utf8',
      )
    ).trim(),
  );
  await backend.db.exec(
    "drop function load_pace_history_replay(uuid,date);create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);insert into supabase_migrations.schema_migrations values('202611230001');",
  );
  const saved = (
    await backend.db.query('select * from pace_history order by day')
  ).rows;
  await backend.db.exec(sql);
  await backend.db.exec(sql);
  expect(
    (await backend.db.query('select * from pace_history order by day')).rows,
  ).toEqual(saved);
  expect((await page()).entries).toHaveLength(31);
});
