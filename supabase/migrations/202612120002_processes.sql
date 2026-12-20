-- Processes use the same owner, revision and vault export as projects.
alter table public.workspaces add column processes jsonb not null default '[]'::jsonb
  check (jsonb_typeof(processes) = 'array' and jsonb_array_length(processes) <= 500);

do $$ declare definition text; begin
  select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) into definition;
  if position('projects=coalesce(payload->''projects'',projects),updated_at=now()' in definition)=0
    or position('preferences=payload->''preferences''' in definition)=0
    then raise exception 'unexpected_save_workspace_definition'; end if;
  definition := replace(definition,
    'projects=coalesce(payload->''projects'',projects),updated_at=now()',
    'projects=coalesce(payload->''projects'',projects),processes=coalesce(payload->''processes'',processes),updated_at=now()');
  definition := replace(definition, 'preferences=payload->''preferences''',
    'preferences=(payload->''preferences'') || case when preferences->''fitnessProjectInitialized'' = ''true''::jsonb then ''{"fitnessProjectInitialized":true}''::jsonb else ''{}''::jsonb end');
  execute definition;

  select pg_get_functiondef('public.load_workspace()'::regprocedure) into definition;
  if position('else ''{}''::jsonb end) from public.workspaces w' in definition)=0
    then raise exception 'unexpected_load_workspace_definition'; end if;
  definition := replace(definition, 'else ''{}''::jsonb end) from public.workspaces w',
    'else ''{}''::jsonb end || case when w.processes <> ''[]''::jsonb then jsonb_build_object(''processes'',w.processes) else ''{}''::jsonb end) from public.workspaces w');
  execute definition;
end $$;
