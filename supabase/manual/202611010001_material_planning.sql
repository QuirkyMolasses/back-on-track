-- Run this entire file in the existing project's Supabase SQL Editor.
-- Applies and records the upgrade atomically; safe to run again after success.
-- Canonical migration: supabase/migrations/202611010001_material_planning.sql

do $bot_upgrade$
declare
  source_sql text := $bot_source$
alter table public.courses add column ects numeric check (ects >= 0 and ects <= 60);
alter table public.courses add column material_plan jsonb not null default '{}'::jsonb check (jsonb_typeof(material_plan)='object');

-- Extend the existing atomic save, retaining its ownership, revision and archive rules.
-- Older clients omitting the new fields must not erase newer planning settings.
do $$ declare definition text; begin
  select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) into definition;
  if position('source_url,last_sync_at)' in definition)=0 then raise exception 'unexpected_save_workspace_definition'; end if;
  definition := replace(definition,'source_url,last_sync_at)','source_url,last_sync_at,ects,material_plan)');
  definition := replace(definition,'(c->>''lastSyncAt'')::timestamptz)', '(c->>''lastSyncAt'')::timestamptz,(c->>''ects'')::numeric,coalesce(c->''materialPlan'',''{}''::jsonb))');
  definition := replace(definition,'last_sync_at=excluded.last_sync_at,archived_at=null',
    'last_sync_at=excluded.last_sync_at,ects=case when c ? ''ects'' then excluded.ects else public.courses.ects end,material_plan=case when c ? ''materialPlan'' then excluded.material_plan else public.courses.material_plan end,archived_at=null');
  execute definition;

  select pg_get_functiondef('public.load_workspace()'::regprocedure) into definition;
  if position(') order by c.name,c.id)' in definition)=0 then raise exception 'unexpected_load_workspace_definition'; end if;
  definition := replace(definition,') order by c.name,c.id)',
    ') || case when c.ects is not null then jsonb_build_object(''ects'',c.ects) else ''{}''::jsonb end || case when c.material_plan<>''{}''::jsonb then jsonb_build_object(''materialPlan'',c.material_plan) else ''{}''::jsonb end order by c.name,c.id)');
  execute definition;

  select pg_get_functiondef('public.course_snapshot(public.courses)'::regprocedure) into definition;
  if position('''[]''::jsonb));' in definition)=0 then raise exception 'unexpected_course_snapshot_definition'; end if;
  definition := replace(definition,'''[]''::jsonb));',
    '''[]''::jsonb)) || case when c.ects is not null then jsonb_build_object(''ects'',c.ects) else ''{}''::jsonb end || case when c.material_plan<>''{}''::jsonb then jsonb_build_object(''materialPlan'',c.material_plan) else ''{}''::jsonb end;');
  execute definition;
end $$;
$bot_source$;
  column_count integer;
  save_definition text;
  load_definition text;
  archive_definition text;
begin
  perform set_config('lock_timeout', '10s', true);
  perform set_config('statement_timeout', '60s', true);

  if to_regclass('supabase_migrations.schema_migrations') is null then
    raise exception 'Migration history is missing. Open the existing Back on Track project.';
  end if;
  lock table supabase_migrations.schema_migrations in exclusive mode;
  if not exists (select 1 from supabase_migrations.schema_migrations where version='202610310003') then
    raise exception 'Required migration 202610310003 is missing. This upgrade is for the existing deployed database.';
  end if;

  select count(*) into column_count from information_schema.columns
    where table_schema='public' and table_name='courses' and column_name in ('ects','material_plan');
  if column_count=0 then
    if exists (select 1 from supabase_migrations.schema_migrations where version='202611010001') then
      raise exception 'Migration history and schema disagree. No changes were made.';
    end if;
    execute source_sql;
  elsif column_count<>2 then
    raise exception 'Only part of the planning schema exists. No migration was recorded; inspect the previous manual change.';
  end if;

  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='courses' and column_name='ects' and data_type='numeric')
    or not exists (select 1 from information_schema.columns where table_schema='public' and table_name='courses' and column_name='material_plan' and data_type='jsonb' and is_nullable='NO') then
    raise exception 'Planning column definitions do not match the migration. No migration was recorded.';
  end if;

  select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) into save_definition;
  select pg_get_functiondef('public.load_workspace()'::regprocedure) into load_definition;
  select pg_get_functiondef('public.course_snapshot(public.courses)'::regprocedure) into archive_definition;
  if position('material_plan' in save_definition)=0
    or position('c ? ''ects''' in save_definition)=0
    or position('c ? ''materialPlan''' in save_definition)=0
    or position('''ects''' in load_definition)=0
    or position('''materialPlan''' in load_definition)=0
    or position('''ects''' in archive_definition)=0
    or position('''materialPlan''' in archive_definition)=0 then
    raise exception 'Planning save/load/archive functions are incomplete. No migration was recorded.';
  end if;

  -- Record only after every schema/function check passes. CLI pushes then skip
  -- this version, including when the original SQL was applied manually earlier.
  insert into supabase_migrations.schema_migrations(version)
    values ('202611010001') on conflict (version) do nothing;
end
$bot_upgrade$;

select '202611010001' as migration,
  exists (select 1 from supabase_migrations.schema_migrations where version='202611010001') as migration_ready;
