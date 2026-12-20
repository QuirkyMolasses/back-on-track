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
