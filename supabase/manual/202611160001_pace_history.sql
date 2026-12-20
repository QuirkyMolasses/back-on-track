-- Run this entire file as postgres in the existing Supabase SQL Editor.
-- Canonical migration: supabase/migrations/202611160001_pace_history.sql
-- Applies and records the upgrade atomically; successful reruns preserve history.
do $bot_upgrade$
declare
  source_sql text := $bot_source$
-- Keep the final committed learning state of each Europe/Berlin calendar day.
-- Existing import logs contain no past completion values: baseline only today.
create table public.pace_history (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  captured_at timestamptz not null,
  revision bigint not null,
  courses jsonb not null check (jsonb_typeof(courses)='array'),
  documents jsonb not null check (jsonb_typeof(documents)='array'),
  primary key(user_id,day)
);
alter table public.pace_history enable row level security;
create policy own_read on public.pace_history for select to authenticated
  using ((select auth.uid())=user_id);
revoke all on public.pace_history from anon,authenticated;
grant select on public.pace_history to authenticated;
grant all on public.pace_history to service_role;

create function public.record_pace_history(owner_id uuid) returns void
language sql security definer set search_path='' as $$
  with capture as (select clock_timestamp() as at)
  insert into public.pace_history(user_id,day,captured_at,revision,courses,documents)
  select w.user_id,(capture.at at time zone 'Europe/Berlin')::date,capture.at,w.revision,
    coalesce((select jsonb_agg(public.course_snapshot(c) order by c.id)
      from public.courses c where c.user_id=w.user_id and c.archived_at is null),'[]'::jsonb),
    coalesce((select jsonb_agg(d.data order by d.course_source_id,d.source_id)
      from public.ilias_documents d where d.user_id=w.user_id),'[]'::jsonb)
  from public.workspaces w cross join capture where w.user_id=owner_id
  on conflict(user_id,day) do update set captured_at=excluded.captured_at,
    revision=excluded.revision,courses=excluded.courses,documents=excluded.documents;
$$;

create function public.capture_pace_history() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform public.record_pace_history(new.user_id);
  return null;
end $$;
-- Deferred until commit: imports write documents AFTER updating the workspace.
create constraint trigger capture_pace_history
after insert or update on public.workspaces deferrable initially deferred
for each row execute function public.capture_pace_history();

create function public.load_pace_history(owner_id uuid,before_day date default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  with page as (
    select day,captured_at,courses,documents from public.pace_history
    where user_id=owner_id and (before_day is null or day<before_day)
    order by day desc limit 32
  ), entries as (select * from page order by day desc limit 31)
  select jsonb_build_object(
    'entries',coalesce((select jsonb_agg(jsonb_build_object('date',day,
      'capturedAt',to_char(captured_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'courses',courses,'documents',documents) order by day desc) from entries),'[]'::jsonb),
    'nextBefore',case when (select count(*) from page)>31 then (select min(day) from entries) else null end
  );
$$;
revoke all on function public.record_pace_history(uuid),public.capture_pace_history(),public.load_pace_history(uuid,date) from public,anon,authenticated;
grant execute on function public.load_pace_history(uuid,date) to service_role;

select public.record_pace_history(user_id) from public.workspaces;
$bot_source$;
begin
  perform set_config('lock_timeout','10s',true);
  perform set_config('statement_timeout','60s',true);
  if to_regclass('supabase_migrations.schema_migrations') is null then
    raise exception 'Migration history missing. Open the existing Back on Track project.';
  end if;
  lock table supabase_migrations.schema_migrations in exclusive mode;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611010001') then
    raise exception 'Required migration 202611010001 is missing.';
  end if;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611160001') then
    if to_regclass('public.pace_history') is not null
      or to_regprocedure('public.record_pace_history(uuid)') is not null
      or to_regprocedure('public.capture_pace_history()') is not null
      or to_regprocedure('public.load_pace_history(uuid,date)') is not null then
      raise exception 'An unrecorded statistics schema already exists. Inspect the previous upgrade before recording it.';
    end if;
    execute source_sql;
  end if;
  if to_regclass('public.pace_history') is null
    or to_regprocedure('public.record_pace_history(uuid)') is null
    or to_regprocedure('public.capture_pace_history()') is null
    or to_regprocedure('public.load_pace_history(uuid,date)') is null
    or not exists(select 1 from pg_trigger where tgrelid='public.workspaces'::regclass
      and tgname='capture_pace_history' and tgdeferrable and tginitdeferred and tgenabled='O')
    or not exists(select 1 from pg_class where oid='public.pace_history'::regclass and relrowsecurity)
    or not exists(select 1 from pg_policies where schemaname='public' and tablename='pace_history' and policyname='own_read') then
    raise exception 'Statistics schema is incomplete. No migration was recorded.';
  end if;
  insert into supabase_migrations.schema_migrations(version) values('202611160001') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611160001' as migration,
  exists(select 1 from supabase_migrations.schema_migrations where version='202611160001') as migration_ready;
