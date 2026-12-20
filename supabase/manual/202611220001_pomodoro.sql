-- Run the entire file as postgres in the existing Supabase SQL Editor.
-- Canonical migration: supabase/migrations/202611220001_pomodoro.sql
-- Successful reruns verify the upgrade without resetting timers or study history.
do $bot_upgrade$
declare source_sql text := $bot_source$
create table public.pomodoro_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0,
  state jsonb, owner_device uuid, lease_until timestamptz,
  last_request_id uuid, tracking_started_at timestamptz not null default clock_timestamp()
);
create table public.study_intervals (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null, started_ms bigint not null, ended_ms bigint not null,
  primary key(user_id,id),
  check(started_ms>=0 and ended_ms>=started_ms and ended_ms-started_ms<=1500000)
);
create table public.completed_work_events (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null, recorded_at timestamptz not null default clock_timestamp(),
  weight numeric not null check(weight between -1000000000000 and 1000000000000),
  primary key(user_id,request_id)
);
create table public.pomodoro_alerts (
  user_id uuid not null references auth.users(id) on delete cascade,
  phase_id uuid not null, primary key(user_id,phase_id)
);
do $$ declare t text; begin
  foreach t in array array['pomodoro_accounts','study_intervals','completed_work_events','pomodoro_alerts'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy own_read on public.%I for select to authenticated using ((select auth.uid())=user_id)',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;

create function public.pomodoro_snapshot(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare answer jsonb; begin
  insert into public.pomodoro_accounts(user_id) values(owner_id) on conflict do nothing;
  select jsonb_build_object('revision',a.revision,'state',a.state,'ownerDevice',a.owner_device,
    'leaseUntil',extract(epoch from a.lease_until)*1000,
    'trackingStartedAt',extract(epoch from a.tracking_started_at)*1000,
    'intervals',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'start',s.started_ms,'end',s.ended_ms) order by s.started_ms,s.id) from public.study_intervals s where s.user_id=owner_id),'[]'::jsonb),
    'work',coalesce((select jsonb_agg(jsonb_build_object('date',d.work_day,'weight',d.weight) order by d.work_day) from (
      select (e.recorded_at at time zone 'Europe/Berlin')::date as work_day,sum(e.weight) weight from public.completed_work_events e where e.user_id=owner_id group by 1
    ) d),'[]'::jsonb)) into answer from public.pomodoro_accounts a where a.user_id=owner_id;
  return answer;
end $$;

create function public.save_pomodoro(owner_id uuid,expected_revision bigint,device_id uuid,request_id uuid,new_state jsonb,takeover boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.pomodoro_accounts; begin
  insert into public.pomodoro_accounts(user_id) values(owner_id) on conflict do nothing;
  select * into a from public.pomodoro_accounts where user_id=owner_id for update;
  if a.last_request_id=request_id then return public.pomodoro_snapshot(owner_id); end if;
  if a.revision<>expected_revision then raise exception 'pomodoro_revision_conflict'; end if;
  if a.owner_device is distinct from device_id and a.state->>'status'='running' and not takeover then
    raise exception 'pomodoro_owned_elsewhere';
  end if;
  update public.pomodoro_accounts set revision=revision+1,state=new_state,owner_device=device_id,last_request_id=request_id,
    lease_until=case when new_state->>'status'='running' then least(clock_timestamp()+interval '60 seconds',to_timestamp((new_state->>'deadline')::double precision/1000)) else clock_timestamp() end
    where user_id=owner_id;
  return public.pomodoro_snapshot(owner_id);
end $$;

create function public.save_study_intervals(owner_id uuid,intervals jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item jsonb; existing public.study_intervals; begin
  insert into public.pomodoro_accounts(user_id) values(owner_id) on conflict do nothing;
  if jsonb_typeof(intervals)<>'array' or jsonb_array_length(intervals)>100 then raise exception 'invalid_intervals'; end if;
  for item in select value from jsonb_array_elements(intervals) loop
    if (item->>'end')::bigint>extract(epoch from clock_timestamp())*1000+300000 then raise exception 'future_interval'; end if;
    select * into existing from public.study_intervals where user_id=owner_id and id=(item->>'id')::uuid for update;
    if found and existing.started_ms<>(item->>'start')::bigint then raise exception 'interval_start_conflict'; end if;
    insert into public.study_intervals(user_id,id,started_ms,ended_ms)
      values(owner_id,(item->>'id')::uuid,(item->>'start')::bigint,(item->>'end')::bigint)
      on conflict(user_id,id) do update set ended_ms=greatest(public.study_intervals.ended_ms,excluded.ended_ms);
  end loop;
  return public.pomodoro_snapshot(owner_id);
end $$;

create function public.commit_workspace_with_work(owner_id uuid,expected_revision bigint,payload jsonb,request_id uuid,accepted jsonb,conflicts jsonb,resolved jsonb,weight_delta numeric) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; answer jsonb; begin
  -- Serialize receipt checks, workspace changes and work recording together.
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text,0));
  select result into previous from public.workspace_requests where user_id=owner_id and id=request_id;
  if previous is not null then return previous; end if;
  answer:=public.commit_workspace_changes(owner_id,expected_revision,payload,request_id,accepted,conflicts,resolved);
  insert into public.pomodoro_accounts(user_id) values(owner_id) on conflict do nothing;
  if weight_delta<>0 then insert into public.completed_work_events(user_id,request_id,weight) values(owner_id,request_id,weight_delta); end if;
  return answer;
end $$;

revoke all on function public.pomodoro_snapshot(uuid),public.save_pomodoro(uuid,bigint,uuid,uuid,jsonb,boolean),public.save_study_intervals(uuid,jsonb),public.commit_workspace_with_work(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric) from public,anon,authenticated;
grant execute on function public.pomodoro_snapshot(uuid),public.save_pomodoro(uuid,bigint,uuid,uuid,jsonb,boolean),public.save_study_intervals(uuid,jsonb),public.commit_workspace_with_work(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric) to service_role;

create function public.claim_pomodoro_alert(owner_id uuid,device_id uuid,phase_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.pomodoro_accounts where user_id=owner_id and owner_device=device_id for update;
  if not found then return false; end if;
  insert into public.pomodoro_alerts(user_id,phase_id) values(owner_id,phase_id) on conflict do nothing;
  return found;
end $$;
revoke all on function public.claim_pomodoro_alert(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_pomodoro_alert(uuid,uuid,uuid) to service_role;
$bot_source$;
begin
  perform set_config('lock_timeout','10s',true);
  perform set_config('statement_timeout','60s',true);
  if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'Migration history missing. Open the existing Back on Track project.'; end if;
  lock table supabase_migrations.schema_migrations in exclusive mode;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611160001') then raise exception 'Required migration 202611160001 is missing.'; end if;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611220001') then
    if to_regclass('public.pomodoro_accounts') is not null or to_regclass('public.study_intervals') is not null or to_regclass('public.completed_work_events') is not null then
      raise exception 'An unrecorded Pomodoro schema exists. Inspect the previous upgrade before recording it.';
    end if;
    execute source_sql;
  end if;
  if to_regprocedure('public.pomodoro_snapshot(uuid)') is null
    or to_regprocedure('public.save_pomodoro(uuid,bigint,uuid,uuid,jsonb,boolean)') is null
    or to_regprocedure('public.save_study_intervals(uuid,jsonb)') is null
    or to_regprocedure('public.commit_workspace_with_work(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb,numeric)') is null
    or (select count(*) from pg_class where oid in (to_regclass('public.pomodoro_accounts'),to_regclass('public.study_intervals'),to_regclass('public.completed_work_events'),to_regclass('public.pomodoro_alerts')) and relrowsecurity)<>4
    or (select count(*) from pg_policies where schemaname='public' and tablename in ('pomodoro_accounts','study_intervals','completed_work_events','pomodoro_alerts') and policyname='own_read')<>4 then
    raise exception 'Pomodoro schema is incomplete. No migration was recorded.';
  end if;
  insert into supabase_migrations.schema_migrations(version) values('202611220001') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611220001' as migration,exists(select 1 from supabase_migrations.schema_migrations where version='202611220001') as migration_ready;
