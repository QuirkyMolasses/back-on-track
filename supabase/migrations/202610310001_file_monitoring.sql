-- Independent file-system metadata; learning items are not written by monitoring.
create table public.ilias_file_inventories (
  user_id uuid not null references auth.users(id) on delete cascade,
  course_source_id text not null,
  revision bigint not null default 0,
  baseline_at timestamptz,last_checked_at timestamptz,last_success_at timestamptz,last_error text,
  file_count integer not null default 0,
  primary key(user_id,course_source_id),
  foreign key(user_id,course_source_id) references public.ilias_courses(user_id,source_id) on delete cascade
);
create table public.ilias_file_entries (
  user_id uuid not null,course_source_id text not null,source_id text not null,
  data jsonb not null,first_seen_at timestamptz not null default now(),last_seen_at timestamptz not null default now(),missing boolean not null default false,
  primary key(user_id,course_source_id,source_id),
  foreign key(user_id,course_source_id) references public.ilias_file_inventories(user_id,course_source_id) on delete cascade
);
create table public.ilias_file_check_requests (
  user_id uuid not null references auth.users(id) on delete cascade,id uuid not null,result jsonb not null,
  created_at timestamptz not null default now(),primary key(user_id,id)
);
do $$ declare t text; begin
  foreach t in array array['ilias_file_inventories','ilias_file_entries','ilias_file_check_requests'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy own_read on public.%I for select to authenticated using ((select auth.uid())=user_id)',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;
create function public.commit_file_inventory(owner_id uuid,course_source text,expected_revision bigint,request_id uuid,inventory jsonb,candidates jsonb,is_complete boolean,warning text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare head public.ilias_file_inventories; prior jsonb; item jsonb; event jsonb; inserted_id uuid;
  fresh jsonb := '[]'; receipt_events jsonb := '[]'; added integer := 0; files integer; at_time timestamptz := now();
begin
  -- Same lock order as learning sync: serialize comparisons and event identities.
  perform 1 from public.workspaces where user_id=owner_id for update;
  select result into prior from public.ilias_file_check_requests where user_id=owner_id and id=request_id;
  if prior is not null then return prior; end if;
  if not exists(select 1 from public.ilias_courses where user_id=owner_id and source_id=course_source and available) then raise exception 'unknown_file_course'; end if;
  insert into public.ilias_file_inventories(user_id,course_source_id) values(owner_id,course_source) on conflict do nothing;
  select * into head from public.ilias_file_inventories where user_id=owner_id and course_source_id=course_source for update;
  if head.revision<>expected_revision then raise exception 'inventory_revision_conflict'; end if;
  if is_complete then
    for item in select value from jsonb_array_elements(inventory) loop
      if item->>'type'='file' and not exists(select 1 from public.ilias_file_entries where user_id=owner_id and course_source_id=course_source and source_id=item->>'id') then
        added:=added+1; fresh:=fresh || jsonb_build_array(item->>'id');
      end if;
    end loop;
    if head.baseline_at is not null then
      for event in select value from jsonb_array_elements(candidates) loop
        if fresh ? (event->>'documentSourceId') then
          inserted_id:=null;
          insert into public.notification_events(id,user_id,event_key,course_id,course_source_id,document_source_id,title,category,url,created_at,deliver_push,desktop,previews)
          values((event->>'id')::uuid,owner_id,event->>'key',(event->>'courseId')::uuid,course_source,event->>'documentSourceId',event->>'title',event->>'category',event->>'url',at_time,(event->>'deliverPush')::boolean,(event->>'desktop')::boolean,(event->>'previews')::boolean)
          on conflict(user_id,event_key) do nothing returning id into inserted_id;
          if inserted_id is not null and (event->>'desktop')::boolean then receipt_events:=receipt_events || jsonb_build_array(event || jsonb_build_object('createdAt',at_time)); end if;
        end if;
      end loop;
    end if;
    update public.ilias_file_entries set missing=true where user_id=owner_id and course_source_id=course_source;
    for item in select value from jsonb_array_elements(inventory) loop
      insert into public.ilias_file_entries(user_id,course_source_id,source_id,data,first_seen_at,last_seen_at,missing)
      values(owner_id,course_source,item->>'id',item,at_time,at_time,false)
      on conflict(user_id,course_source_id,source_id) do update set data=excluded.data,last_seen_at=excluded.last_seen_at,missing=false;
    end loop;
    select count(*) into files from jsonb_array_elements(inventory) e where e->>'type'='file';
    update public.ilias_file_inventories set revision=revision+1,baseline_at=coalesce(baseline_at,at_time),last_checked_at=at_time,last_success_at=at_time,last_error=warning,file_count=files
      where user_id=owner_id and course_source_id=course_source returning * into head;
  else
    update public.ilias_file_inventories set last_checked_at=at_time,last_error=coalesce(warning,'Dateiprüfung unvollständig; Ausgangsbasis unverändert.') where user_id=owner_id and course_source_id=course_source;
    files:=head.file_count; added:=0;
  end if;
  prior:=jsonb_build_object('requestId',request_id,'revision',head.revision,'baseline',head.baseline_at is not null,'files',files,'added',case when expected_revision=0 then 0 else added end,'complete',is_complete,'events',receipt_events);
  insert into public.ilias_file_check_requests(user_id,id,result) values(owner_id,request_id,prior);
  -- Notify existing workspace subscribers without touching learning data.
  update public.workspaces set revision=revision+1,updated_at=now() where user_id=owner_id;
  return prior;
end $$;
revoke all on function public.commit_file_inventory(uuid,text,bigint,uuid,jsonb,jsonb,boolean,text) from public,anon,authenticated;
grant execute on function public.commit_file_inventory(uuid,text,bigint,uuid,jsonb,jsonb,boolean,text) to service_role;

-- Shared event keys must also deduplicate receipts, not only database rows.
create or replace function public.commit_ilias_sync_request(owner_id uuid,expected_revision bigint,payload jsonb,documents jsonb,events jsonb,baselines jsonb,request_id uuid,receipt jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; r bigint; eligible jsonb; delivered jsonb; begin
  if request_id is not null then
    select result into previous from public.workspace_requests where user_id=owner_id and id=request_id;
    if previous is not null then return previous; end if;
  end if;
  -- Files already present in the independent baseline are historical to sync.
  select coalesce(jsonb_agg(e),'[]') into eligible from jsonb_array_elements(events) e
    where not exists(select 1 from public.ilias_file_entries f where f.user_id=owner_id and f.course_source_id=e->>'courseSourceId' and f.source_id=e->>'documentSourceId');
  r:=public.commit_ilias_sync(owner_id,expected_revision,payload,documents,eligible,baselines);
  select coalesce(jsonb_agg(e),'[]') into delivered from jsonb_array_elements(receipt->'events') e
    where exists(select 1 from public.notification_events n where n.user_id=owner_id and n.id=(e->>'id')::uuid);
  previous:=receipt || jsonb_build_object('revision',r,'events',delivered);
  if request_id is not null then insert into public.workspace_requests(user_id,id,result) values(owner_id,request_id,previous); end if;
  return previous;
end $$;
