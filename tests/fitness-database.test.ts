import { beforeAll, afterAll, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import {
  fitnessResponseSchema,
  startFitness,
  fitnessDate,
  addDays,
  fitnessProgress,
  verifyFitnessBalances,
  applyFitnessRequest,
  advanceFitness,
  muscleGroups,
  type FitnessAction,
} from '../packages/domain/src/index';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => backend?.close());
async function call(
  action?: FitnessAction,
  id = crypto.randomUUID(),
  token = 'fixture-user',
) {
  const r = await fetch(
    backend.origin + '/api/fitness?timeZone=Pacific%2FAuckland',
    {
      method: action ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: action ? JSON.stringify({ requestId: id, action }) : undefined,
    },
  );
  return { status: r.status, body: await r.json() };
}
it('initializes the authenticated account at zero in its local timezone, without altering study data', async () => {
  const r = await call();
  expect(r.status).toBe(200);
  const s = fitnessResponseSchema.parse(r.body).state!;
  expect(s.timeZone).toBe('Pacific/Auckland');
  expect(fitnessProgress(s).overallDays).toBe(0);
  expect((await backend.db.query('select * from habits')).rows).toHaveLength(0);
});
it('makes retries idempotent, rejects request-id reuse, and keeps original session credits', async () => {
  let s = fitnessResponseSchema.parse((await call()).body).state!;
  const date = fitnessDate(s.timeZone),
    id = crypto.randomUUID();
  const action: FitnessAction = {
    type: 'muscle',
    date,
    group: 'legs',
    done: true,
    configId: s.configId,
  };
  const first = await call(action, id);
  expect(first.status).toBe(200);
  const retry = await call(action, id);
  expect(retry.body.revision).toBe(first.body.revision);
  expect(retry.body.outcome).toEqual(first.body.outcome);
  expect(
    (await call({ type: 'settings', fields: { sound: false } }, id)).status,
  ).toBe(409);
  await call({
    type: 'settings',
    fields: { muscles: { legs: { sessionMinutes: 30 } } },
  });
  s = fitnessResponseSchema.parse((await call()).body).state!;
  expect(s.activities[0]!.muscles.legs!.minutes).toBe(15);
  const removed = await call({
    type: 'muscle',
    date,
    group: 'legs',
    done: false,
    configId: s.configId,
    sessionId: s.activities[0]!.muscles.legs!.id,
  });
  expect(removed.body.outcome.deltaMinutes).toBe(-15);
  expect(verifyFitnessBalances(removed.body.state)).toBe(true);
});
it('serializes parallel session additions and merges independent settings without duplicate credits', async () => {
  const s = fitnessResponseSchema.parse((await call()).body).state!,
    date = fitnessDate(s.timeZone);
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      call({
        type: 'muscle',
        date,
        group: 'arms',
        done: true,
        configId: s.configId,
      }),
    ),
  );
  expect(results.every((r) => r.status === 200)).toBe(true);
  await Promise.all([
    call({ type: 'settings', fields: { aerobicWeekly: 200 } }),
    call({
      type: 'settings',
      fields: { muscles: { back: { sessionMinutes: 20 } } },
    }),
  ]);
  const last = fitnessResponseSchema.parse((await call()).body).state!;
  expect(
    last.activities.find((a) => a.date === date)!.muscles.arms!.minutes,
  ).toBe(15);
  expect(last.targets.aerobicWeekly).toBe(200);
  expect(last.targets.muscles.back.sessionMinutes).toBe(20);
  expect(verifyFitnessBalances(last)).toBe(true);
});
it('handles multiple missed days with frozen requirements and immutable opening snapshots', async () => {
  const today = fitnessDate('Pacific/Auckland'),
    start = addDays(today, -10),
    seed = startFitness(start, 'Pacific/Auckland');
  await backend.db.query(
    'update fitness_accounts set state=$2::jsonb,revision=revision+1 where user_id=$1',
    [fixtureAccount, JSON.stringify(seed)],
  );
  const s = fitnessResponseSchema.parse((await call()).body).state!;
  expect(s.days).toHaveLength(11);
  expect(fitnessProgress(s).overallDays).toBe(-10);
  const changed = await call({
    type: 'settings',
    fields: { aerobicWeekly: 500 },
  });
  expect(changed.body.state.balanceUnits).toEqual(s.balanceUnits);
  expect(changed.body.state.days).toEqual(s.days);
  expect((await call()).body.state.balanceUnits).toEqual(s.balanceUnits);
});
it('rejects invalid activity/target input, anonymous and foreign-origin requests', async () => {
  expect((await fetch(backend.origin + '/api/fitness')).status).toBe(401);
  expect(
    (
      await fetch(backend.origin + '/api/fitness', {
        headers: {
          Authorization: 'Bearer fixture-user',
          Origin: 'https://other.example',
        },
      })
    ).status,
  ).toBe(403);
  expect(
    (await call({ type: 'settings', fields: { aerobicWeekly: 0 } })).status,
  ).toBe(400);
  expect(
    (
      await call({
        type: 'aerobic',
        date: addDays(fitnessDate('Pacific/Auckland'), 1),
        minutes: 10,
        previous: 0,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await fetch(backend.origin + '/api/fitness?timeZone=invalid', {
        headers: { Authorization: 'Bearer fixture-user' },
      })
    ).status,
  ).toBe(400);
});
it('keeps data private across accounts and denies direct authenticated mutation/RPC execution', async () => {
  const other = await call(undefined, undefined, 'fixture-user-b');
  expect(other.body.state.activities).toHaveLength(0);
  await backend.db.exec('set role authenticated');
  try {
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [secondFixtureAccount],
    );
    const own = (
      await backend.db.query<{ user_id: string }>(
        'select * from fitness_accounts',
      )
    ).rows;
    expect(own.map((r) => r.user_id)).toEqual([secondFixtureAccount]);
    expect(
      (await backend.db.query('select * from fitness_requests')).rows,
    ).toHaveLength(0);
    await expect(
      backend.db.query('select fitness_snapshot($1)', [fixtureAccount]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      backend.db.query('delete from fitness_accounts'),
    ).rejects.toThrow(/permission denied/);
  } finally {
    await backend.db.exec('reset role');
  }
});

it('persists explicit day corrections and retries exactly once through the authenticated API', async () => {
  const today = fitnessDate('Pacific/Auckland'),
    yesterday = addDays(today, -1);
  let seed = startFitness(yesterday, 'Pacific/Auckland');
  seed = applyFitnessRequest(
    seed,
    {
      requestId: crypto.randomUUID(),
      action: {
        type: 'settings',
        fields: {
          aerobicWeekly: 120,
          muscles: Object.fromEntries(
            muscleGroups.map((g) => [g, { enabled: g === 'core' }]),
          ),
        },
      },
    },
    yesterday,
  ).state;
  seed = applyFitnessRequest(
    seed,
    {
      requestId: crypto.randomUUID(),
      action: { type: 'aerobic', date: yesterday, minutes: 29, previous: 0 },
    },
    yesterday,
  ).state;
  seed = advanceFitness(seed, today);
  seed = applyFitnessRequest(
    seed,
    {
      requestId: crypto.randomUUID(),
      action: {
        type: 'muscle',
        date: today,
        group: 'core',
        done: true,
        configId: seed.configId,
      },
    },
    today,
  ).state;
  await backend.db.query(
    'update fitness_accounts set state=$2::jsonb,revision=revision+1 where user_id=$1',
    [fixtureAccount, JSON.stringify(seed)],
  );
  const action: FitnessAction = {
      type: 'requirements',
      date: yesterday,
      configId: seed.configId,
      previous: seed.days[0]!.requirements,
    },
    id = crypto.randomUUID();
  const first = await call(action, id);
  expect(first.status).toBe(200);
  expect(fitnessProgress(first.body.state).overallDays).toBeCloseTo(
    1.0533333333,
  );
  expect(first.body.state.activities).toEqual(seed.activities);
  expect(first.body.state.days[1].originalOpening.days).toBe(
    seed.days[1]!.openingDays,
  );
  expect(first.body.state.requirementCorrections).toHaveLength(1);
  expect(first.body.outcome).toMatchObject({
    deltaMinutes: 0,
    celebrate: false,
  });
  const repeated = await call(action, id);
  expect(repeated.body.revision).toBe(first.body.revision);
  expect(verifyFitnessBalances(repeated.body.state)).toBe(true);
  expect(
    (
      await call({
        type: 'settings',
        fields: { aerobicWeekly: 99 },
        recalculateDate: yesterday,
      })
    ).status,
  ).toBe(409);
  expect((await call()).body.state).toEqual(first.body.state);
  expect(
    (await call(undefined, undefined, 'fixture-user-b')).body.state.activities,
  ).toEqual([]);
});

it('keeps the manual upgrade identical to the canonical migration and safe to replay without losing data', async () => {
  const canonical = await readFile(
    'supabase/migrations/202611260001_fitness.sql',
    'utf8',
  );
  const manual = await readFile(
    'supabase/manual/202611260001_fitness.sql',
    'utf8',
  );
  expect(manual.split('$bot_source$')[1]!.trim()).toBe(canonical.trim());
  const before = (await call()).body;
  await backend.db.exec(`create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations(version text primary key);
    insert into supabase_migrations.schema_migrations values('202611250001'),('202611260001') on conflict do nothing;`);
  await backend.db.exec(manual);
  await backend.db.exec(manual);
  expect((await call()).body).toEqual(before);
  await backend.db.query(
    "delete from supabase_migrations.schema_migrations where version='202611250001'",
  );
  await expect(backend.db.exec(manual)).rejects.toThrow('Required migration');
  expect((await call()).body).toEqual(before);
});

it('applies the SQL Editor migration atomically to an installation without Fitness and preserves new activity on replay', async () => {
  const manual = await readFile(
    'supabase/manual/202611260001_fitness.sql',
    'utf8',
  );
  // This is the disposable PGlite fixture, never a connected user database.
  await backend.db.exec(`
    drop function public.fitness_receipt(uuid,uuid,text), public.commit_fitness(uuid,bigint,jsonb,uuid,text,jsonb), public.fitness_snapshot(uuid);
    drop table public.fitness_requests, public.fitness_accounts;
    delete from supabase_migrations.schema_migrations where version='202611260001';
    insert into supabase_migrations.schema_migrations values('202611250001') on conflict do nothing;
    create function supabase_migrations.reject_fitness_record() returns trigger language plpgsql as $$begin raise exception 'test_record_failure'; end$$;
    create trigger reject_record before insert on supabase_migrations.schema_migrations for each row execute function supabase_migrations.reject_fitness_record();
  `);
  await expect(backend.db.exec(manual)).rejects.toThrow('test_record_failure');
  expect(
    (
      await backend.db.query(
        "select to_regclass('public.fitness_accounts') as table_name",
      )
    ).rows,
  ).toEqual([{ table_name: null }]);
  await backend.db.exec(
    'drop trigger reject_record on supabase_migrations.schema_migrations',
  );
  await backend.db.exec(manual);
  const initial = (await call()).body.state;
  expect(fitnessProgress(initial).overallDays).toBe(0);
  const recorded = await call({
    type: 'aerobic',
    date: fitnessDate(initial.timeZone),
    minutes: 42.5,
    previous: 0,
  });
  expect(recorded.status).toBe(200);
  await backend.db.exec(manual);
  expect((await call()).body.state).toEqual(recorded.body.state);
});
