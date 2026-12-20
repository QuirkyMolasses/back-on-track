-- Run as postgres in the existing Supabase SQL Editor; never resets fitness data.
-- Canonical migration: supabase/migrations/202611260001_fitness.sql
do $bot_upgrade$
declare source_sql text := $bot_source$
-- Fitness has its own ledger; study progress, habits and Pomodoro are untouched.
create table public.fitness_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0,
  state jsonb,
  updated_at timestamptz not null default clock_timestamp(),
  check(state is null or jsonb_typeof(state)='object')
);
create table public.fitness_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  request_hash text not null,
  outcome jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(user_id,id)
);
do $$ declare t text; begin
  foreach t in array array['fitness_accounts','fitness_requests'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy own_read on public.%I for select to authenticated using ((select auth.uid())=user_id)',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;
create function public.fitness_snapshot(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 insert into public.fitness_accounts(user_id) values(owner_id) on conflict do nothing;
 return (select jsonb_build_object('revision',revision,'state',state) from public.fitness_accounts where user_id=owner_id);
end $$;
create function public.commit_fitness(owner_id uuid,expected_revision bigint,next_state jsonb,request_id uuid default null,request_hash text default null,request_outcome jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account public.fitness_accounts; prior public.fitness_requests;
begin
 insert into public.fitness_accounts(user_id) values(owner_id) on conflict do nothing;
 select * into account from public.fitness_accounts where user_id=owner_id for update;
 if request_id is not null then
  select * into prior from public.fitness_requests where user_id=owner_id and id=request_id;
  if found then
   if prior.request_hash is distinct from request_hash then raise exception 'fitness_request_reused'; end if;
   return jsonb_build_object('revision',account.revision,'state',account.state,'outcome',prior.outcome);
  end if;
 end if;
 if account.revision<>expected_revision then raise exception 'fitness_revision_conflict'; end if;
 if next_state is null or jsonb_typeof(next_state)<>'object' then raise exception 'invalid_fitness_state'; end if;
 update public.fitness_accounts set state=next_state,revision=revision+1,updated_at=clock_timestamp() where user_id=owner_id returning * into account;
 if request_id is not null then
  if request_hash is null or request_outcome is null then raise exception 'invalid_fitness_request'; end if;
  insert into public.fitness_requests(user_id,id,request_hash,outcome) values(owner_id,request_id,request_hash,request_outcome);
 end if;
 return jsonb_build_object('revision',account.revision,'state',account.state,'outcome',request_outcome);
end $$;
create function public.fitness_receipt(owner_id uuid,request_id uuid,request_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare prior public.fitness_requests;
begin
 select * into prior from public.fitness_requests where user_id=owner_id and id=request_id;
 if not found then return 'null'::jsonb; end if;
 if prior.request_hash is distinct from request_hash then raise exception 'fitness_request_reused'; end if;
 return public.fitness_snapshot(owner_id)||jsonb_build_object('outcome',prior.outcome);
end $$;
revoke all on function public.fitness_snapshot(uuid),public.commit_fitness(uuid,bigint,jsonb,uuid,text,jsonb),public.fitness_receipt(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fitness_snapshot(uuid),public.commit_fitness(uuid,bigint,jsonb,uuid,text,jsonb),public.fitness_receipt(uuid,uuid,text) to service_role;
$bot_source$;
begin
 perform set_config('lock_timeout','10s',true);
 perform set_config('statement_timeout','60s',true);
 if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'Migration history missing.'; end if;
 lock table supabase_migrations.schema_migrations in exclusive mode;
 if not exists(select 1 from supabase_migrations.schema_migrations where version='202611250001') then raise exception 'Required migration 202611250001 is missing.'; end if;
 if not exists(select 1 from supabase_migrations.schema_migrations where version='202611260001') then
  if to_regclass('public.fitness_accounts') is not null then raise exception 'Unrecorded fitness upgrade exists; inspect before applying.'; end if;
  execute source_sql;
 end if;
 if to_regprocedure('public.commit_fitness(uuid,bigint,jsonb,uuid,text,jsonb)') is null then raise exception 'Fitness interface missing; migration not recorded.'; end if;
 insert into supabase_migrations.schema_migrations(version) values('202611260001') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611260001' as migration,exists(select 1 from supabase_migrations.schema_migrations where version='202611260001') as migration_ready;
