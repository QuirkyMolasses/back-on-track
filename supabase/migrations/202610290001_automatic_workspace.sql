-- Additive synchronization upgrade. Existing workspace/source identities remain.
alter table public.ilias_integrations add column workspace_sync_version integer not null default 0;
create table public.workspace_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null, result jsonb not null, created_at timestamptz not null default now(),
  primary key(user_id,id)
);
create table public.workspace_conflicts (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null, data jsonb not null, created_at timestamptz not null default now(),
  primary key(user_id,id)
);
do $$ declare t text; begin
  foreach t in array array['workspace_requests','workspace_conflicts'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy own_read on public.%I for select to authenticated using ((select auth.uid())=user_id)',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;

-- Omitting an archived course must not archive all of its children. An explicit
-- child deletion in a course that is present continues to archive that child.
do $$ declare definition text; begin
  select pg_get_functiondef('public.save_workspace(jsonb,bigint)'::regprocedure) into definition;
  definition := replace(definition,'where i.user_id=owner_id and not exists(',
    'where i.user_id=owner_id and exists(select 1 from jsonb_array_elements(payload->''courses'') present where (present->>''id'')::uuid=i.course_id) and not exists(');
  definition := replace(definition,'where existing_category.user_id=owner_id and not exists(',
    'where existing_category.user_id=owner_id and exists(select 1 from jsonb_array_elements(payload->''courses'') present where (present->>''id'')::uuid=existing_category.course_id) and not exists(');
  execute definition;
end $$;
update public.categories child set archived_at=null from public.courses c
  where child.course_id=c.id and c.archived_at is not null and child.archived_at=c.archived_at;
update public.learning_items child set archived_at=null from public.courses c
  where child.course_id=c.id and c.archived_at is not null and child.archived_at=c.archived_at;

create function public.course_snapshot(c public.courses) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('id',c.id,'name',c.name,'description',c.description,
    'startDate',c.start_date,'examDate',c.exam_date,'bufferDays',c.buffer_days,
    'followUpDays',c.follow_up_days,'mode',c.mode,'sourceId',c.source_id,'sourceUrl',c.source_url,
    'lastSyncAt',case when c.last_sync_at is null then null else to_char(c.last_sync_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
    'categories',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'name',v.name,'weight',v.weight,'order',v.sort_order) order by v.sort_order,v.id)
      from public.categories v where v.course_id=c.id and v.user_id=c.user_id and v.archived_at is null),'[]'::jsonb),
    'items',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'title',v.title,'categoryId',v.category_id,'completion',v.completion,
      'weightOverride',v.weight_override,'relevant',v.relevant,'uploadedOn',v.uploaded_on,'source',v.source,'overrides',to_jsonb(v.overrides))
      || case when v.upload_uncertain then jsonb_build_object('uploadUncertain',true) else '{}'::jsonb end order by v.id)
      from public.learning_items v where v.course_id=c.id and v.user_id=c.user_id and v.archived_at is null),'[]'::jsonb));
$$;

create function public.workspace_snapshot(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare snapshot jsonb; begin
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  insert into public.workspaces(user_id,preferences) values(owner_id,'{"theme":"system","locale":"de","rules":[]}') on conflict do nothing;
  perform 1 from public.workspaces where user_id=owner_id for share;
  select public.load_workspace() into snapshot;
  return snapshot || jsonb_build_object(
    'documents',coalesce((select jsonb_agg(data order by course_source_id,source_id) from public.ilias_documents where user_id=owner_id),'[]'::jsonb),
    'archive',coalesce((select jsonb_agg(jsonb_build_object('course',public.course_snapshot(c),'archivedAt',c.archived_at) order by c.archived_at desc,c.id)
      from public.courses c where c.user_id=owner_id and c.archived_at is not null),'[]'::jsonb),
    'conflicts',coalesce((select jsonb_agg(data order by created_at,id) from public.workspace_conflicts where user_id=owner_id),'[]'::jsonb));
end $$;

create function public.commit_workspace_changes(owner_id uuid,expected_revision bigint,payload jsonb,request_id uuid,accepted jsonb,conflicts jsonb,resolved jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; r bigint; conflict jsonb; begin
  select result into previous from public.workspace_requests where user_id=owner_id and id=request_id;
  if previous is not null then return previous; end if;
  -- Definer functions must independently reject foreign IDs before upserts.
  if exists(select 1 from public.courses c join jsonb_array_elements(payload->'courses') j on c.id=(j->>'id')::uuid where c.user_id<>owner_id)
    or exists(select 1 from public.categories c join (select cat from jsonb_array_elements(payload->'courses') j cross join lateral jsonb_array_elements(j->'categories') cat) j on c.id=(j.cat->>'id')::uuid where c.user_id<>owner_id)
    or exists(select 1 from public.learning_items c join (select item from jsonb_array_elements(payload->'courses') j cross join lateral jsonb_array_elements(j->'items') item) j on c.id=(j.item->>'id')::uuid where c.user_id<>owner_id)
    then raise exception 'foreign_workspace_id'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  r := public.save_workspace(payload,expected_revision);
  delete from public.workspace_conflicts where user_id=owner_id and id in (select value::text::uuid from jsonb_array_elements_text(resolved));
  for conflict in select value from jsonb_array_elements(conflicts) loop
    insert into public.workspace_conflicts(user_id,id,data) values(owner_id,(conflict->>'id')::uuid,conflict)
      on conflict(user_id,id) do update set data=excluded.data;
  end loop;
  previous := jsonb_build_object('revision',r,'acknowledged',accepted);
  insert into public.workspace_requests(user_id,id,result) values(owner_id,request_id,previous);
  return previous;
end $$;

create function public.reconcile_favourites(owner_id uuid,inventory jsonb,complete boolean,confirmed boolean) returns bigint
language plpgsql security definer set search_path='' as $$
declare item jsonb; target uuid; r bigint; begin
  insert into public.workspaces(user_id,preferences) values(owner_id,'{"theme":"system","locale":"de","rules":[]}') on conflict do nothing;
  select revision into r from public.workspaces where user_id=owner_id for update;
  for item in select value from jsonb_array_elements(inventory) loop
    select c.id into target from public.courses c left join public.ilias_courses s on s.user_id=owner_id and s.source_id=item->>'id'
      where c.user_id=owner_id and (c.id=s.course_id or c.source_id=item->>'id')
      order by (c.id=s.course_id) desc nulls last,(c.archived_at is null) desc,c.id limit 1;
    if target is null then
      target:=gen_random_uuid();
      insert into public.courses(id,user_id,name,start_date,exam_date,buffer_days,follow_up_days,mode,source_id,source_url)
        values(target,owner_id,item->>'title',(now() at time zone 'Europe/Berlin')::date,null,7,7,'exam',item->>'id',item->>'url');
    else update public.courses set archived_at=null where id=target and user_id=owner_id; end if;
    insert into public.ilias_courses(user_id,source_id,title,url,course_id,selected,available,last_seen_at)
      values(owner_id,item->>'id',item->>'title',item->>'url',target,true,true,now())
      on conflict(user_id,source_id) do update set title=excluded.title,url=excluded.url,course_id=excluded.course_id,selected=true,available=true,last_seen_at=now();
  end loop;
  if complete and confirmed then
    update public.ilias_courses s set available=false,selected=false where s.user_id=owner_id
      and not exists(select 1 from jsonb_array_elements(inventory) j where j->>'id'=s.source_id);
    update public.courses c set archived_at=coalesce(c.archived_at,now()) from public.ilias_courses s
      where s.user_id=owner_id and c.user_id=owner_id and c.id=s.course_id and not s.available and c.source_id is not null;
  end if;
  update public.workspaces set revision=r+1,updated_at=now() where user_id=owner_id;
  update public.ilias_integrations set discovery_coverage='visible-only',updated_at=now() where user_id=owner_id;
  return r+1;
end $$;

create function public.commit_ilias_sync_request(owner_id uuid,expected_revision bigint,payload jsonb,documents jsonb,events jsonb,baselines jsonb,request_id uuid,receipt jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; r bigint; begin
  if request_id is not null then
    select result into previous from public.workspace_requests where user_id=owner_id and id=request_id;
    if previous is not null then return previous; end if;
  end if;
  r:=public.commit_ilias_sync(owner_id,expected_revision,payload,documents,events,baselines);
  previous:=receipt || jsonb_build_object('revision',r);
  if request_id is not null then insert into public.workspace_requests(user_id,id,result) values(owner_id,request_id,previous); end if;
  return previous;
end $$;

revoke all on function public.course_snapshot(public.courses),public.workspace_snapshot(uuid),public.commit_workspace_changes(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb),public.reconcile_favourites(uuid,jsonb,boolean,boolean),public.commit_ilias_sync_request(uuid,bigint,jsonb,jsonb,jsonb,jsonb,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.course_snapshot(public.courses),public.workspace_snapshot(uuid),public.commit_workspace_changes(uuid,bigint,jsonb,uuid,jsonb,jsonb,jsonb),public.reconcile_favourites(uuid,jsonb,boolean,boolean),public.commit_ilias_sync_request(uuid,bigint,jsonb,jsonb,jsonb,jsonb,uuid,jsonb) to service_role;
do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='workspaces') then alter publication supabase_realtime add table public.workspaces; end if;
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='ilias_integrations') then alter publication supabase_realtime add table public.ilias_integrations; end if;
  end if;
end $$;
