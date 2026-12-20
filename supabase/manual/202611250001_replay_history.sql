-- Run this entire file in the existing project's SQL Editor as postgres.
-- Canonical migration: supabase/migrations/202611250001_replay_history.sql
-- Read-only replay interface; saved course states and output events remain intact.
do $bot_upgrade$
declare source_sql text := $bot_source$
-- Read original daily inputs plus the preceding state, including at page boundaries.
-- Recalculation is intentionally performed on every load, not stored as a stale total.
create function public.load_pace_history_replay(owner_id uuid,before_day date default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  with page as (
    select day,captured_at,courses,documents from public.pace_history
    where user_id=owner_id and (before_day is null or day<before_day)
    order by day desc limit 32
  ), entries as (select * from page order by day desc limit 31),
  baseline as (select * from page order by day desc offset 31 limit 1)
  select jsonb_build_object(
    'entries',coalesce((select jsonb_agg(jsonb_build_object('date',day,
      'capturedAt',to_char(captured_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'courses',courses,'documents',documents) order by day desc) from entries),'[]'::jsonb),
    'baseline',(select jsonb_build_object('date',day,
      'capturedAt',to_char(captured_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'courses',courses,'documents',documents) from baseline),
    'nextBefore',case when exists(select 1 from baseline) then (select min(day) from entries) else null end
  );
$$;
revoke all on function public.load_pace_history_replay(uuid,date) from public,anon,authenticated;
grant execute on function public.load_pace_history_replay(uuid,date) to service_role;
$bot_source$;
begin
  perform set_config('lock_timeout','10s',true);
  perform set_config('statement_timeout','60s',true);
  if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'Migration history missing.'; end if;
  lock table supabase_migrations.schema_migrations in exclusive mode;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611230001') then raise exception 'Required migration 202611230001 is missing.'; end if;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611250001') then
    if to_regprocedure('public.load_pace_history_replay(uuid,date)') is not null then raise exception 'An unrecorded replay upgrade exists. Inspect the previous upgrade.'; end if;
    execute source_sql;
  end if;
  if to_regprocedure('public.load_pace_history_replay(uuid,date)') is null then raise exception 'Replay interface is missing. No migration was recorded.'; end if;
  insert into supabase_migrations.schema_migrations(version) values('202611250001') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611250001' as migration,exists(select 1 from supabase_migrations.schema_migrations where version='202611250001') as migration_ready;
