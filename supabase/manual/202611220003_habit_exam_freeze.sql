-- Run this entire file in the existing project's SQL Editor as postgres.
-- Canonical migration: supabase/migrations/202611220003_habit_exam_freeze.sql
-- Applies only the pending upgrade and records it in the same transaction.
do $bot_upgrade$
declare source_sql text := $bot_source$
-- Preserve automatic freezes separately from editable vacation days.
alter table public.habit_accounts add column exam_program jsonb;
alter table public.habits add column hide_when_behind boolean not null default false,
  add column auto_frozen_days date[] not null default '{}',
  add column freeze_checked_through date;

-- Versioned RPCs keep the deployed v1 clients working during the upgrade.
create function public.habits_snapshot_v2(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare base jsonb; answer jsonb; begin
  base:=public.habits_snapshot(owner_id);
  select base||jsonb_build_object('program',a.exam_program,'habits',coalesce((
    select jsonb_agg(j.value||jsonb_build_object('hideWhenBehind',h.hide_when_behind,
      'autoFrozenDays',h.auto_frozen_days,'freezeCheckedThrough',h.freeze_checked_through) order by j.ordinality)
    from jsonb_array_elements(base->'habits') with ordinality j(value,ordinality)
    join public.habits h on h.id=(j.value->>'id')::uuid and h.user_id=owner_id
  ),'[]'::jsonb)) into answer from public.habit_accounts a where a.user_id=owner_id;
  return answer;
end $$;

create function public.apply_habit_action_v2(owner_id uuid,request_id uuid,action jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare kind text:=action->>'type'; target uuid; enabled boolean; previous boolean;
begin
  insert into public.habit_accounts(user_id) values(owner_id) on conflict do nothing;
  perform 1 from public.habit_accounts where user_id=owner_id for update;
  if exists(select 1 from public.habit_requests where user_id=owner_id and id=request_id) then return public.habits_snapshot_v2(owner_id); end if;
  if kind='program' then
    if action->'program'->>'option' not in ('week-each','week-first','days-each','days-first')
      or jsonb_typeof(action->'program'->'customDays') is distinct from 'number'
      or (action->'program'->>'customDays')::numeric not between 0 and 730
      or trunc((action->'program'->>'customDays')::numeric)<>(action->'program'->>'customDays')::numeric
      or action->'program'->>'option' is null then raise exception 'invalid_habit_program'; end if;
    update public.habit_accounts set exam_program=action->'program',revision=revision+1 where user_id=owner_id;
    insert into public.habit_requests(user_id,id) values(owner_id,request_id);
  else
    target:=case when kind='create' then (action->'habit'->>'id')::uuid else (action->>'habitId')::uuid end;
    select hide_when_behind into previous from public.habits where user_id=owner_id and id=target;
    perform public.apply_habit_action(owner_id,request_id,action);
    if kind='create' and previous is null then enabled:=coalesce((action->'habit'->>'hideWhenBehind')::boolean,false);
    elsif kind='edit' and action->'fields' ? 'hideWhenBehind' then enabled:=(action->'fields'->>'hideWhenBehind')::boolean;
    end if;
    if enabled is not null then
      update public.habits set hide_when_behind=enabled,
        freeze_checked_through=case when enabled and not coalesce(previous,false)
          then (clock_timestamp() at time zone 'Europe/Berlin')::date-1 else freeze_checked_through end
        where user_id=owner_id and id=target;
    end if;
  end if;
  return public.habits_snapshot_v2(owner_id);
end $$;

create function public.record_habit_freezes(owner_id uuid,expected_revision bigint,checked_day date,freezes jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare entry jsonb; h public.habits; dates date[]; changed boolean:=false;
begin
  perform 1 from public.habit_accounts where user_id=owner_id and revision=expected_revision for update;
  if not found then raise exception 'habit_revision_conflict'; end if;
  if checked_day<>(clock_timestamp() at time zone 'Europe/Berlin')::date-1
    or jsonb_typeof(freezes)<>'array' or jsonb_array_length(freezes)>100 then raise exception 'invalid_habit_freezes'; end if;
  for entry in select value from jsonb_array_elements(freezes) loop
    select * into h from public.habits where user_id=owner_id and id=(entry->>'habitId')::uuid;
    if not found or not h.hide_when_behind or h.freeze_checked_through is null or h.freeze_checked_through>=checked_day then continue; end if;
    select coalesce(array_agg(distinct d order by d),'{}') into dates from (
      select unnest(h.auto_frozen_days) as d union
      select value::date from jsonb_array_elements_text(entry->'days')
        where value::date>h.freeze_checked_through and value::date>=h.start_date and value::date<=checked_day
    ) selected;
    if cardinality(dates)>100000 then raise exception 'habit_limit'; end if;
    update public.habits set auto_frozen_days=dates,freeze_checked_through=checked_day where user_id=owner_id and id=h.id;
    changed:=true;
  end loop;
  if changed then update public.habit_accounts set revision=revision+1 where user_id=owner_id; end if;
  return public.habits_snapshot_v2(owner_id);
end $$;

revoke all on function public.habits_snapshot_v2(uuid),public.apply_habit_action_v2(uuid,uuid,jsonb),public.record_habit_freezes(uuid,bigint,date,jsonb) from public,anon,authenticated;
grant execute on function public.habits_snapshot_v2(uuid),public.apply_habit_action_v2(uuid,uuid,jsonb),public.record_habit_freezes(uuid,bigint,date,jsonb) to service_role;
$bot_source$;
begin
  perform set_config('lock_timeout','10s',true);
  perform set_config('statement_timeout','60s',true);
  if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'Migration history missing.'; end if;
  lock table supabase_migrations.schema_migrations in exclusive mode;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611220002') then raise exception 'Required migration 202611220002 is missing.'; end if;
  if not exists(select 1 from supabase_migrations.schema_migrations where version='202611220003') then
    if exists(select 1 from information_schema.columns where table_schema='public' and table_name='habits' and column_name='hide_when_behind') then raise exception 'An unrecorded automatic freeze schema exists. Inspect the previous upgrade.'; end if;
    execute source_sql;
  end if;
  if to_regprocedure('public.habits_snapshot_v2(uuid)') is null
    or to_regprocedure('public.apply_habit_action_v2(uuid,uuid,jsonb)') is null
    or to_regprocedure('public.record_habit_freezes(uuid,bigint,date,jsonb)') is null
    or (select count(*) from information_schema.columns where table_schema='public' and table_name='habits' and column_name in ('hide_when_behind','auto_frozen_days','freeze_checked_through'))<>3
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='habit_accounts' and column_name='exam_program') then
    raise exception 'Automatic freeze schema is incomplete. No migration was recorded.';
  end if;
  insert into supabase_migrations.schema_migrations(version) values('202611220003') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611220003' as migration,exists(select 1 from supabase_migrations.schema_migrations where version='202611220003') as migration_ready;
