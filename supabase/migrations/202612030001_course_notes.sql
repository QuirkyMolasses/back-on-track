-- Personal notes follow the course through saves, imports and archiving.
alter table public.courses add column notes text check (length(notes) <= 3000);

do $$ declare definition text; begin
  select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) into definition;
  if position('source_url,last_sync_at,ects,material_plan)' in definition)=0
    or position('material_plan=case when c ? ''materialPlan'' then excluded.material_plan else public.courses.material_plan end' in definition)=0
    then raise exception 'unexpected_save_workspace_definition'; end if;
  definition := replace(definition,'source_url,last_sync_at,ects,material_plan)',
    'source_url,last_sync_at,ects,material_plan,notes)');
  definition := replace(definition,'coalesce(c->''materialPlan'',''{}''::jsonb))',
    'coalesce(c->''materialPlan'',''{}''::jsonb),c->>''notes'')');
  -- Clients created before notes existed must preserve the saved text.
  definition := replace(definition,'material_plan=case when c ? ''materialPlan'' then excluded.material_plan else public.courses.material_plan end',
    'material_plan=case when c ? ''materialPlan'' then excluded.material_plan else public.courses.material_plan end,notes=case when c ? ''notes'' then excluded.notes else public.courses.notes end');
  execute definition;

  select pg_get_functiondef('public.load_workspace()'::regprocedure) into definition;
  if position('case when c.material_plan<>''{}''::jsonb then jsonb_build_object(''materialPlan'',c.material_plan) else ''{}''::jsonb end' in definition)=0
    then raise exception 'unexpected_load_workspace_definition'; end if;
  definition := replace(definition,'case when c.material_plan<>''{}''::jsonb then jsonb_build_object(''materialPlan'',c.material_plan) else ''{}''::jsonb end',
    'case when c.material_plan<>''{}''::jsonb then jsonb_build_object(''materialPlan'',c.material_plan) else ''{}''::jsonb end || case when c.notes is not null then jsonb_build_object(''notes'',c.notes) else ''{}''::jsonb end');
  execute definition;

  select pg_get_functiondef('public.course_snapshot(public.courses)'::regprocedure) into definition;
  if position('''materialPlan'',c.material_plan) else ''{}''::jsonb end;' in definition)=0
    then raise exception 'unexpected_course_snapshot_definition'; end if;
  definition := replace(definition,'''materialPlan'',c.material_plan) else ''{}''::jsonb end;',
    '''materialPlan'',c.material_plan) else ''{}''::jsonb end || case when c.notes is not null then jsonb_build_object(''notes'',c.notes) else ''{}''::jsonb end;');
  execute definition;
end $$;
