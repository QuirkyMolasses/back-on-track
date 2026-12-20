-- Run this entire file as postgres in the existing Supabase SQL Editor.
-- Canonical migration: supabase/migrations/202611220002_habits.sql
-- Applies atomically; successful reruns preserve habits and vacation dates.
do $bot_upgrade$
declare source_sql text := $bot_source$
create table public.habit_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0
);
create table public.habits (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check(length(trim(name)) between 1 and 200),
  color text not null check(color in ('sage','blue','amber','rose','violet','teal')),
  start_date date not null check(start_date>='1900-01-01'),
  created_at timestamptz not null default clock_timestamp(),
  unique(id,user_id)
);
create index habits_owner on public.habits(user_id,created_at,id);
create table public.habit_completions (
  user_id uuid not null references auth.users(id) on delete cascade,
  habit_id uuid not null, day date not null check(day>='1900-01-01'),
  primary key(user_id,habit_id,day),
  foreign key(habit_id,user_id) references public.habits(id,user_id) on delete cascade
);
create table public.habit_vacations (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null check(day>='1900-01-01'),primary key(user_id,day)
);
create table public.habit_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null, created_at timestamptz not null default clock_timestamp(),primary key(user_id,id)
);
do $$ declare t text; begin
  foreach t in array array['habit_accounts','habits','habit_completions','habit_vacations','habit_requests'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy own_read on public.%I for select to authenticated using ((select auth.uid())=user_id)',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;

create function public.habits_snapshot(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare answer jsonb; begin
  insert into public.habit_accounts(user_id) values(owner_id) on conflict do nothing;
  select jsonb_build_object('revision',a.revision,
    'habits',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'color',h.color,'startDate',h.start_date,
      'completedDays',coalesce((select jsonb_agg(c.day order by c.day) from public.habit_completions c where c.user_id=owner_id and c.habit_id=h.id),'[]'::jsonb)) order by h.created_at,h.id)
      from public.habits h where h.user_id=owner_id),'[]'::jsonb),
    'vacationDays',coalesce((select jsonb_agg(v.day order by v.day) from public.habit_vacations v where v.user_id=owner_id),'[]'::jsonb))
    into answer from public.habit_accounts a where a.user_id=owner_id;
  return answer;
end $$;

create function public.apply_habit_action(owner_id uuid,request_id uuid,action jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare kind text:=action->>'type'; target uuid; first_day date; last_day date; today date:=(clock_timestamp() at time zone 'Europe/Berlin')::date;
begin
  insert into public.habit_accounts(user_id) values(owner_id) on conflict do nothing;
  perform 1 from public.habit_accounts where user_id=owner_id for update;
  if exists(select 1 from public.habit_requests where user_id=owner_id and id=request_id) then return public.habits_snapshot(owner_id); end if;
  if kind='create' then
    target:=(action->'habit'->>'id')::uuid;
    if exists(select 1 from public.habits where id=target and user_id<>owner_id) then raise exception 'foreign_habit_id'; end if;
    if (select count(*) from public.habits where user_id=owner_id)>=100 and not exists(select 1 from public.habits where id=target and user_id=owner_id) then raise exception 'habit_limit'; end if;
    insert into public.habits(id,user_id,name,color,start_date) values(target,owner_id,trim(action->'habit'->>'name'),action->'habit'->>'color',(action->'habit'->>'startDate')::date)
      on conflict(id) do nothing;
  elsif kind='edit' then
    update public.habits set name=case when action->'fields' ? 'name' then trim(action->'fields'->>'name') else name end,
      color=case when action->'fields' ? 'color' then action->'fields'->>'color' else color end,
      start_date=case when action->'fields' ? 'startDate' then (action->'fields'->>'startDate')::date else start_date end
      where user_id=owner_id and id=(action->>'habitId')::uuid;
  elsif kind='delete' then
    delete from public.habits where user_id=owner_id and id=(action->>'habitId')::uuid;
  elsif kind='completion' then
    first_day:=(action->>'date')::date;
    if first_day>today then raise exception 'future_completion'; end if;
    if (action->>'done')::boolean then
      insert into public.habit_completions(user_id,habit_id,day)
        select owner_id,h.id,first_day from public.habits h where h.user_id=owner_id and h.id=(action->>'habitId')::uuid and first_day>=h.start_date
        on conflict do nothing;
    else delete from public.habit_completions where user_id=owner_id and habit_id=(action->>'habitId')::uuid and day=first_day;
    end if;
  elsif kind='vacation' then
    first_day:=(action->>'start')::date; last_day:=(action->>'end')::date;
    if last_day<first_day or last_day-first_day>3660 then raise exception 'invalid_vacation_range'; end if;
    if (action->>'vacation')::boolean then
      insert into public.habit_vacations(user_id,day) select owner_id,first_day+i from generate_series(0,last_day-first_day) i on conflict do nothing;
      if (select count(*) from public.habit_vacations where user_id=owner_id)>100000 then raise exception 'habit_limit'; end if;
    else delete from public.habit_vacations where user_id=owner_id and day between first_day and last_day;
    end if;
  else raise exception 'invalid_habit_action'; end if;
  update public.habit_accounts set revision=revision+1 where user_id=owner_id;
  insert into public.habit_requests(user_id,id) values(owner_id,request_id);
  return public.habits_snapshot(owner_id);
end $$;
revoke all on function public.habits_snapshot(uuid),public.apply_habit_action(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.habits_snapshot(uuid),public.apply_habit_action(uuid,uuid,jsonb) to service_role;
$bot_source$;
begin
  perform set_config('lock_timeout','10s',true);
  perform set_config('statement_timeout','60s',true);
  if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'Migration history is missing. Open the existing Back on Track project.'; end if;
  lock table supabase_migrations.schema_migrations in exclusive mode;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611220001') then raise exception 'Required migration 202611220001 is missing.'; end if;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611220002') then
    if to_regclass('public.habits') is not null or to_regclass('public.habit_accounts') is not null or to_regclass('public.habit_completions') is not null or to_regclass('public.habit_vacations') is not null or to_regclass('public.habit_requests') is not null then raise exception 'An unrecorded Habits schema exists. Inspect the previous upgrade.'; end if;
    execute source_sql;
  end if;
  if to_regprocedure('public.habits_snapshot(uuid)') is null or to_regprocedure('public.apply_habit_action(uuid,uuid,jsonb)') is null
    or (select count(*) from pg_class where oid in (to_regclass('public.habit_accounts'),to_regclass('public.habits'),to_regclass('public.habit_completions'),to_regclass('public.habit_vacations'),to_regclass('public.habit_requests')) and relrowsecurity)<>5
    or (select count(*) from pg_policies where schemaname='public' and tablename in ('habit_accounts','habits','habit_completions','habit_vacations','habit_requests') and policyname='own_read')<>5 then raise exception 'Habits schema is incomplete. No migration was recorded.'; end if;
  insert into supabase_migrations.schema_migrations(version) values('202611220002') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611220002' as migration,exists(select 1 from supabase_migrations.schema_migrations where version='202611220002') as migration_ready;
