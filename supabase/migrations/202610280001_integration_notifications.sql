-- Additive, data-preserving upgrade: snapshot omissions become reversible archives.
alter table public.learning_items add column upload_uncertain boolean not null default false;
alter table public.courses add column archived_at timestamptz;
alter table public.categories add column archived_at timestamptz;
alter table public.learning_items add column archived_at timestamptz;
alter table public.sync_events add column archived_at timestamptz;
-- Retain archived source records while enforcing uniqueness for active items.
alter table public.learning_items drop constraint learning_items_course_id_source_id_key;
create unique index learning_items_active_source on public.learning_items(course_id,source_id) where archived_at is null;

create or replace function public.save_workspace(payload jsonb, expected_revision bigint) returns bigint
language plpgsql security invoker set search_path = '' as $$
declare
  owner_id uuid := auth.uid(); current_revision bigint; c jsonb; cat jsonb; item jsonb; event jsonb;
begin
  if owner_id is null then raise exception 'authentication_required'; end if;
  if (payload->>'version')::integer is distinct from 1 or jsonb_typeof(payload->'courses') is distinct from 'array'
    or jsonb_typeof(payload->'history') is distinct from 'array'
    or jsonb_array_length(payload->'courses') > 500 or jsonb_array_length(payload->'history') > 100
    or octet_length(payload::text) > 5000000 then raise exception 'invalid_workspace'; end if;
  insert into public.workspaces(user_id,preferences) values(owner_id,payload->'preferences') on conflict(user_id) do nothing;
  select revision into current_revision from public.workspaces where user_id=owner_id for update;
  if current_revision is distinct from expected_revision then raise exception 'revision_conflict'; end if;
  -- User omissions are archived reversibly; no existing rows are destroyed.
  update public.learning_items i set archived_at=coalesce(i.archived_at,now()) where i.user_id=owner_id and not exists(select 1 from jsonb_array_elements(payload->'courses') snapshot_course cross join lateral jsonb_array_elements(snapshot_course->'items') j where (j->>'id')::uuid=i.id);
  update public.categories existing_category set archived_at=coalesce(existing_category.archived_at,now()) where existing_category.user_id=owner_id and not exists(select 1 from jsonb_array_elements(payload->'courses') snapshot_course cross join lateral jsonb_array_elements(snapshot_course->'categories') j where (j->>'id')::uuid=existing_category.id);
  update public.courses existing_course set archived_at=coalesce(existing_course.archived_at,now()) where existing_course.user_id=owner_id and not exists(select 1 from jsonb_array_elements(payload->'courses') j where (j->>'id')::uuid=existing_course.id);
  update public.sync_events s set archived_at=coalesce(s.archived_at,now()) where s.user_id=owner_id and not exists(select 1 from jsonb_array_elements(payload->'history') j where (j->>'id')::uuid=s.id);
  for c in select value from jsonb_array_elements(payload->'courses') loop
    if jsonb_typeof(c->'categories') is distinct from 'array' or jsonb_typeof(c->'items') is distinct from 'array'
      or jsonb_array_length(c->'categories') > 100 or jsonb_array_length(c->'items') > 10000 then raise exception 'invalid_course'; end if;
    insert into public.courses(id,user_id,name,description,start_date,exam_date,buffer_days,follow_up_days,mode,source_id,source_url,last_sync_at)
    values((c->>'id')::uuid,owner_id,c->>'name',c->>'description',(c->>'startDate')::date,(c->>'examDate')::date,
      (c->>'bufferDays')::integer,(c->>'followUpDays')::integer,c->>'mode',c->>'sourceId',c->>'sourceUrl',(c->>'lastSyncAt')::timestamptz)
    on conflict(id) do update set name=excluded.name,description=excluded.description,start_date=excluded.start_date,exam_date=excluded.exam_date,buffer_days=excluded.buffer_days,follow_up_days=excluded.follow_up_days,mode=excluded.mode,source_id=excluded.source_id,source_url=excluded.source_url,last_sync_at=excluded.last_sync_at,archived_at=null;
    for cat in select value from jsonb_array_elements(c->'categories') loop
      insert into public.categories(id,user_id,course_id,name,weight,sort_order)
      values((cat->>'id')::uuid,owner_id,(c->>'id')::uuid,cat->>'name',(cat->>'weight')::numeric,(cat->>'order')::integer)
      on conflict(id) do update set name=excluded.name,weight=excluded.weight,sort_order=excluded.sort_order,archived_at=null;
    end loop;
    for item in select value from jsonb_array_elements(c->'items') loop
      insert into public.learning_items(id,user_id,course_id,category_id,title,completion,weight_override,relevant,uploaded_on,source,overrides,upload_uncertain)
      values((item->>'id')::uuid,owner_id,(c->>'id')::uuid,(item->>'categoryId')::uuid,item->>'title',(item->>'completion')::numeric,
        (item->>'weightOverride')::numeric,(item->>'relevant')::boolean,(item->>'uploadedOn')::date,nullif(item->'source','null'::jsonb),
        array(select jsonb_array_elements_text(item->'overrides')),coalesce((item->>'uploadUncertain')::boolean,false))
      on conflict(id) do update set category_id=excluded.category_id,title=excluded.title,completion=excluded.completion,weight_override=excluded.weight_override,relevant=excluded.relevant,uploaded_on=excluded.uploaded_on,source=excluded.source,overrides=excluded.overrides,upload_uncertain=excluded.upload_uncertain,archived_at=null;
    end loop;
  end loop;
  for event in select value from jsonb_array_elements(payload->'history') loop
    insert into public.sync_events(id,user_id,course_id,original_course_id,synced_at,added,updated,warnings)
    values((event->>'id')::uuid,owner_id,(select id from public.courses where id=(event->>'courseId')::uuid and user_id=owner_id),
      (event->>'courseId')::uuid,(event->>'at')::timestamptz,(event->>'added')::integer,(event->>'updated')::integer,event->'warnings') on conflict(id) do update set synced_at=excluded.synced_at,added=excluded.added,updated=excluded.updated,warnings=excluded.warnings,archived_at=null;
  end loop;
  update public.workspaces set revision=current_revision+1,preferences=payload->'preferences',updated_at=now() where user_id=owner_id;
  return current_revision+1;
end $$;


create or replace function public.load_workspace() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce((select jsonb_build_object('revision',w.revision,'workspace',jsonb_build_object(
    'version',1,'preferences',w.preferences,
    'courses',coalesce((select jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name,'description',c.description,'startDate',c.start_date,'examDate',c.exam_date,
      'bufferDays',c.buffer_days,'followUpDays',c.follow_up_days,'mode',c.mode,'sourceId',c.source_id,'sourceUrl',c.source_url,
      'lastSyncAt',case when c.last_sync_at is null then null else to_char(c.last_sync_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
      'categories',coalesce((select jsonb_agg(jsonb_build_object('id',cat.id,'name',cat.name,'weight',cat.weight,'order',cat.sort_order) order by cat.sort_order,cat.id)
        from public.categories cat where cat.archived_at is null and cat.course_id=c.id and cat.user_id=auth.uid()),'[]'::jsonb),
      'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'title',i.title,'categoryId',i.category_id,'completion',i.completion,
        'weightOverride',i.weight_override,'relevant',i.relevant,'uploadedOn',i.uploaded_on,'source',i.source,'overrides',to_jsonb(i.overrides)) || case when i.upload_uncertain then jsonb_build_object('uploadUncertain',true) else '{}'::jsonb end order by i.id)
        from public.learning_items i where i.archived_at is null and i.course_id=c.id and i.user_id=auth.uid()),'[]'::jsonb)
      ) order by c.name,c.id) from public.courses c where c.archived_at is null and c.user_id=auth.uid()),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'at',to_char(s.synced_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'courseId',s.original_course_id,'added',s.added,'updated',s.updated,'warnings',s.warnings) order by s.synced_at desc,s.id)
      from public.sync_events s where s.archived_at is null and s.user_id=auth.uid()),'[]'::jsonb)
    )) from public.workspaces w where w.user_id=auth.uid()),jsonb_build_object('revision',0,'workspace',null));
$$;
