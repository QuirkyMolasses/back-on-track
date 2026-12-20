create table public.study_effort_samples (
  user_id uuid not null references public.pomodoro_accounts(user_id) on delete cascade,
  id uuid not null,
  course_id uuid not null,
  kind text not null check (kind in ('lectures','exercises','worksheets','tutorials','tutorialSheets','other')),
  recorded_ms bigint not null check (recorded_ms between 1 and 4102444800000),
  duration_ms bigint not null check (duration_ms between 1 and 4102444800000),
  units numeric not null check (units > 0 and units <= 10000),
  assigned_work numeric not null check (assigned_work between -100000000 and 100000000),
  primary key (user_id,id)
);
alter table public.study_effort_samples enable row level security;
create policy own_read on public.study_effort_samples
  for select to authenticated using ((select auth.uid())=user_id);
revoke all on public.study_effort_samples from public,anon,authenticated;
grant select on public.study_effort_samples to authenticated;
create policy encrypted_content_guard on public.study_effort_samples
  as restrictive for all to authenticated
  using (not public.has_private_vault()) with check (not public.has_private_vault());
create trigger encrypted_content_only before insert or update on public.study_effort_samples
  for each row execute function public.guard_private_content();

-- Export the samples before vault activation. Deleting the timer account
-- then clears the plaintext samples through the foreign key.
do $$ declare definition text; begin
  select pg_get_functiondef('public.private_legacy_export(uuid)'::regprocedure) into definition;
  execute replace(definition,'''study_intervals'',''completed_work_events''',
    '''study_intervals'',''study_effort_samples'',''completed_work_events''');
  select pg_get_functiondef('public.activate_private_vault(uuid,bigint,text)'::regprocedure) into definition;
  execute replace(definition,'''study_intervals'',''completed_work_events''',
    '''study_intervals'',''study_effort_samples'',''completed_work_events''');
end $$;

create function public.save_study_effort(owner_id uuid, samples jsonb) returns void
language sql security definer set search_path='' as $$
  insert into public.study_effort_samples
    (user_id,id,course_id,kind,recorded_ms,duration_ms,units,assigned_work)
  select owner_id,s.id,s."courseId",s.kind,s.at,s.milliseconds,s.units,s."assignedWork"
  from jsonb_to_recordset(samples) as s(
    id uuid,"courseId" uuid,kind text,at bigint,milliseconds bigint,units numeric,"assignedWork" numeric
  )
  on conflict (user_id,id) do nothing;
$$;

create function public.pomodoro_snapshot_with_effort(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare base jsonb; samples jsonb;
begin
  base:=public.pomodoro_snapshot_ects(owner_id);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',s.id,'courseId',s.course_id,'kind',s.kind,'at',s.recorded_ms,
    'milliseconds',s.duration_ms,'units',s.units,'assignedWork',s.assigned_work
  ) order by s.recorded_ms,s.id),'[]'::jsonb) into samples
  from public.study_effort_samples s where s.user_id=owner_id;
  return base||jsonb_build_object('effort',samples);
end $$;

revoke all on function public.save_study_effort(uuid,jsonb),
  public.pomodoro_snapshot_with_effort(uuid) from public,anon,authenticated;
grant execute on function public.save_study_effort(uuid,jsonb),
  public.pomodoro_snapshot_with_effort(uuid) to service_role;
