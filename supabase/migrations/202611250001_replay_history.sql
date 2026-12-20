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
