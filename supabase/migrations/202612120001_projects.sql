-- Keep projects with the revisioned workspace, including during vault migration.
alter table public.workspaces add column projects jsonb not null default '[]'::jsonb
  check (jsonb_typeof(projects) = 'array' and jsonb_array_length(projects) <= 500);

do $$ declare definition text; begin
  select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) into definition;
  if position('preferences=payload->''preferences'',updated_at=now()' in definition)=0
    then raise exception 'unexpected_save_workspace_definition'; end if;
  -- Older workspace writers may omit projects. An explicit empty list clears them.
  definition := replace(definition,
    'preferences=payload->''preferences'',updated_at=now()',
    'preferences=payload->''preferences'',projects=coalesce(payload->''projects'',projects),updated_at=now()');
  execute definition;

  select pg_get_functiondef('public.load_workspace()'::regprocedure) into definition;
  if position(')) from public.workspaces w' in definition)=0
    then raise exception 'unexpected_load_workspace_definition'; end if;
  definition := replace(definition, ')) from public.workspaces w',
    ') || case when w.projects <> ''[]''::jsonb then jsonb_build_object(''projects'',w.projects) else ''{}''::jsonb end) from public.workspaces w');
  execute definition;
end $$;
