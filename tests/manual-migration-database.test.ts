import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { emptyWorkspace } from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

const version = '202611010001';
const manualSql = await readFile(
  'supabase/manual/202611010001_material_planning.sql',
  'utf8',
);
const sourceSql = await readFile(
  `supabase/migrations/${version}_material_planning.sql`,
  'utf8',
);
const owner = '00000000-0000-4000-8000-000000000001';

async function baseline() {
  const db = new PGlite();
  try {
    await db.exec(`create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
      create schema auth;create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      insert into auth.users values('${owner}');
      create schema supabase_migrations;
      create table supabase_migrations.schema_migrations(version text primary key, name text, statements text[]);`);
    for (const file of (await readdir('supabase/migrations'))
      .filter((name) => name.endsWith('.sql') && name < version)
      .sort()) {
      await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
      await db.query(
        'insert into supabase_migrations.schema_migrations(version) values ($1)',
        [file.split('_')[0]],
      );
    }
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      owner,
    ]);
    const workspace = { ...emptyWorkspace(), courses: [fixtureCourse()] };
    await db.query('select save_workspace($1::jsonb,0)', [
      JSON.stringify(workspace),
    ]);
    return { db, workspace };
  } catch (error) {
    await db.close();
    throw error;
  }
}
async function hasColumn(db: PGlite, column: string) {
  return (
    (
      await db.query(
        "select 1 from information_schema.columns where table_schema='public' and table_name='courses' and column_name=$1",
        [column],
      )
    ).rows.length > 0
  );
}
async function recorded(db: PGlite) {
  return (
    await db.query(
      'select 1 from supabase_migrations.schema_migrations where version=$1',
      [version],
    )
  ).rows.length;
}

it('embeds the exact tested migration rather than a second schema implementation', () => {
  expect(manualSql.split('$bot_source$')[1]!.trim()).toBe(sourceSql.trim());
});

it('applies and records the upgrade once, retaining existing and subsequently entered progress on replay', async () => {
  const { db, workspace } = await baseline();
  try {
    await db.exec(manualSql);
    expect(await recorded(db)).toBe(1);
    const load = async () =>
      (
        await db.query<{
          data: { workspace: typeof workspace; revision: number };
        }>('select load_workspace() as data')
      ).rows[0]!.data;
    expect((await load()).workspace).toEqual(workspace);
    workspace.courses[0]!.ects = 7.5;
    workspace.courses[0]!.materialPlan = {
      lectures: { total: 12, completed: 7 },
    };
    await db.query('select save_workspace($1::jsonb,$2)', [
      JSON.stringify(workspace),
      (await load()).revision,
    ]);
    await db.exec(manualSql);
    expect((await load()).workspace).toEqual(workspace);
    expect(await recorded(db)).toBe(1);
  } finally {
    await db.close();
  }
}, 30000);

it('records an already fully applied manual migration without attempting to add the columns again', async () => {
  const { db } = await baseline();
  try {
    await db.exec(sourceSql);
    await db.exec(manualSql);
    expect(await recorded(db)).toBe(1);
  } finally {
    await db.close();
  }
}, 30000);

it('rolls back columns and function updates if recording history fails, then permits a clean retry', async () => {
  const { db } = await baseline();
  try {
    await db.exec(`create function supabase_migrations.reject_record() returns trigger language plpgsql as $$begin raise exception 'test_history_failure'; end$$;
      create trigger reject_record before insert on supabase_migrations.schema_migrations for each row execute function supabase_migrations.reject_record();`);
    await expect(db.exec(manualSql)).rejects.toThrow('test_history_failure');
    expect(await hasColumn(db, 'ects')).toBe(false);
    expect(await hasColumn(db, 'material_plan')).toBe(false);
    expect(await recorded(db)).toBe(0);
    expect(
      (
        await db.query<{ definition: string }>(
          "select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) as definition",
        )
      ).rows[0]!.definition,
    ).not.toContain('material_plan');
    await db.exec(
      'drop trigger reject_record on supabase_migrations.schema_migrations',
    );
    await db.exec(manualSql);
    expect(await recorded(db)).toBe(1);
  } finally {
    await db.close();
  }
}, 30000);

it.each([
  'partial columns',
  'incomplete functions',
  'inconsistent history',
  'missing prerequisite',
])(
  'refuses %s without falsely recording success',
  async (state) => {
    const { db } = await baseline();
    try {
      if (state === 'partial columns')
        await db.exec('alter table courses add column ects numeric');
      if (state === 'incomplete functions')
        await db.exec(
          "alter table courses add column ects numeric;alter table courses add column material_plan jsonb not null default '{}'",
        );
      if (state === 'inconsistent history')
        await db.query(
          'insert into supabase_migrations.schema_migrations(version) values ($1)',
          [version],
        );
      if (state === 'missing prerequisite')
        await db.query(
          "delete from supabase_migrations.schema_migrations where version='202610310003'",
        );
      await expect(db.exec(manualSql)).rejects.toThrow();
      expect(await recorded(db)).toBe(state === 'inconsistent history' ? 1 : 0);
      expect(await hasColumn(db, 'material_plan')).toBe(
        state === 'incomplete functions',
      );
      if (state === 'inconsistent history' || state === 'missing prerequisite')
        expect(await hasColumn(db, 'ects')).toBe(false);
    } finally {
      await db.close();
    }
  },
  30000,
);
