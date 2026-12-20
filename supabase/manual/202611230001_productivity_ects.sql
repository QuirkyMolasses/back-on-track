-- Run the entire file in the existing project's SQL Editor as postgres.
-- Canonical migration: supabase/migrations/202611230001_productivity_ects.sql
-- Keeps original raw events and all study intervals; applies only the pending upgrade.
do $bot_upgrade$
declare source_sql text := $bot_source$
-- Raw historical weights cannot be converted without the original per-course state.
-- Keep them intact and mark every new completion event with its actual unit.
alter table public.completed_work_events
  add column unit text not null default 'raw' check(unit in ('raw','ects')),
  add column incomplete boolean not null default false;
alter table public.pomodoro_accounts add column productivity_started_at timestamptz;

-- Retain the legacy interface and its original units for old timer RPCs/clients.
create or replace function public.pomodoro_snapshot(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare answer jsonb; begin
  insert into public.pomodoro_accounts(user_id) values(owner_id) on conflict do nothing;
  select jsonb_build_object('revision',a.revision,'state',a.state,'ownerDevice',a.owner_device,
    'leaseUntil',extract(epoch from a.lease_until)*1000,
    'trackingStartedAt',extract(epoch from a.tracking_started_at)*1000,
    'intervals',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'start',s.started_ms,'end',s.ended_ms) order by s.started_ms,s.id) from public.study_intervals s where s.user_id=owner_id),'[]'::jsonb),
    'work',coalesce((select jsonb_agg(jsonb_build_object('date',d.work_day,'weight',d.weight) order by d.work_day) from (
      select (e.recorded_at at time zone 'Europe/Berlin')::date as work_day,sum(e.weight) weight
      from public.completed_work_events e where e.user_id=owner_id and e.unit='raw' group by 1
    ) d),'[]'::jsonb)) into answer from public.pomodoro_accounts a where a.user_id=owner_id;
  return answer;
end $$;

create function public.pomodoro_snapshot_ects(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare base jsonb; answer jsonb; begin
  base:=public.pomodoro_snapshot(owner_id);
  update public.pomodoro_accounts set productivity_started_at=clock_timestamp() where user_id=owner_id and productivity_started_at is null;
  select base||jsonb_build_object('workUnit','ects',
    'productivityStartedAt',extract(epoch from a.productivity_started_at)*1000,
    'work',coalesce((select jsonb_agg(jsonb_build_object('date',d.work_day,'weight',d.weight,'incomplete',d.incomplete) order by d.work_day) from (
      select (e.recorded_at at time zone 'Europe/Berlin')::date as work_day,
        sum(case when e.unit='ects' then e.weight else 0 end) as weight,
        bool_or(e.unit='raw' or e.incomplete) as incomplete
      from public.completed_work_events e where e.user_id=owner_id
        and (e.unit='ects' or e.recorded_at>=a.productivity_started_at) group by 1
    ) d),'[]'::jsonb)) into answer from public.pomodoro_accounts a where a.user_id=owner_id;
  return answer;
end $$;

create function public.commit_workspace_with_ects(owner_id uuid,expected_revision bigint,payload jsonb,request_id uuid,accepted jsonb,conflicts jsonb,resolved jsonb,ects_delta numeric,work_incomplete boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; answer jsonb; begin
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text,0));
  select result into previous from public.workspace_requests where user_id=owner_id and id=request_id;
  if previous is not null then return previous; end if;
  answer:=public.commit_workspace_changes(owner_id,expected_revision,payload,request_id,accepted,conflicts,resolved);
  insert into public.pomodoro_accounts(user_id) values(owner_id) on conflict do nothing;
  update public.pomodoro_accounts set productivity_started_at=clock_timestamp() where user_id=owner_id and productivity_started_at is null;
  if ects_delta<>0 or work_incomplete then
    insert into public.completed_work_events(user_id,request_id,weight,unit,incomplete) values(owner_id,request_id,ects_delta,'ects',work_incomplete);
  end if;
  return answer;
end $$;

revoke all on function public.pomodoro_snapshot_ects(uuid),public.commit_workspace_with_ects(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric,boolean) from public,anon,authenticated;
grant execute on function public.pomodoro_snapshot_ects(uuid),public.commit_workspace_with_ects(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric,boolean) to service_role;
$bot_source$;
begin
  perform set_config('lock_timeout','10s',true);
  perform set_config('statement_timeout','60s',true);
  if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'Migration history missing.'; end if;
  lock table supabase_migrations.schema_migrations in exclusive mode;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611220003') then raise exception 'Required migration 202611220003 is missing.'; end if;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611230001') then
    if exists(select 1 from information_schema.columns where table_schema='public' and table_name='completed_work_events' and column_name='unit') then raise exception 'An unrecorded productivity upgrade exists. Inspect the previous upgrade.'; end if;
    execute source_sql;
  end if;
  if to_regprocedure('public.pomodoro_snapshot_ects(uuid)') is null
    or to_regprocedure('public.commit_workspace_with_ects(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric,boolean)') is null
    or (select count(*) from information_schema.columns where table_schema='public' and table_name='completed_work_events' and column_name in ('unit','incomplete'))<>2
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='pomodoro_accounts' and column_name='productivity_started_at')
    or (select count(*) from pg_class where oid in (to_regclass('public.pomodoro_accounts'),to_regclass('public.completed_work_events')) and relrowsecurity)<>2 then
    raise exception 'ECTS productivity schema is incomplete. No migration was recorded.';
  end if;
  insert into supabase_migrations.schema_migrations(version) values('202611230001') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611230001' as migration,exists(select 1 from supabase_migrations.schema_migrations where version='202611230001') as migration_ready;
