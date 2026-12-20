alter table public.courses add column ects numeric check (ects >= 0 and ects <= 60);
alter table public.courses add column material_plan jsonb not null default '{}'::jsonb check (jsonb_typeof(material_plan)='object');

-- Extend the existing atomic save, retaining its ownership, revision and archive rules.
-- Older clients omitting the new fields must not erase newer planning settings.
do $$ declare definition text; begin
  select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) into definition;
  if position('source_url,last_sync_at)' in definition)=0 then raise exception 'unexpected_save_workspace_definition'; end if;
  definition := replace(definition,'source_url,last_sync_at)','source_url,last_sync_at,ects,material_plan)');
  definition := replace(definition,'(c->>''lastSyncAt'')::timestamptz)', '(c->>''lastSyncAt'')::timestamptz,(c->>''ects'')::numeric,coalesce(c->''materialPlan'',''{}''::jsonb))');
  definition := replace(definition,'last_sync_at=excluded.last_sync_at,archived_at=null',
    'last_sync_at=excluded.last_sync_at,ects=case when c ? ''ects'' then excluded.ects else public.courses.ects end,material_plan=case when c ? ''materialPlan'' then excluded.material_plan else public.courses.material_plan end,archived_at=null');
  execute definition;

  select pg_get_functiondef('public.load_workspace()'::regprocedure) into definition;
  if position(') order by c.name,c.id)' in definition)=0 then raise exception 'unexpected_load_workspace_definition'; end if;
  definition := replace(definition,') order by c.name,c.id)',
    ') || case when c.ects is not null then jsonb_build_object(''ects'',c.ects) else ''{}''::jsonb end || case when c.material_plan<>''{}''::jsonb then jsonb_build_object(''materialPlan'',c.material_plan) else ''{}''::jsonb end order by c.name,c.id)');
  execute definition;

  select pg_get_functiondef('public.course_snapshot(public.courses)'::regprocedure) into definition;
  if position('''[]''::jsonb));' in definition)=0 then raise exception 'unexpected_course_snapshot_definition'; end if;
  definition := replace(definition,'''[]''::jsonb));',
    '''[]''::jsonb)) || case when c.ects is not null then jsonb_build_object(''ects'',c.ects) else ''{}''::jsonb end || case when c.material_plan<>''{}''::jsonb then jsonb_build_object(''materialPlan'',c.material_plan) else ''{}''::jsonb end;');
  execute definition;
end $$;
