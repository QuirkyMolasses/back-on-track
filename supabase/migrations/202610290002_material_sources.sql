-- Saved material folders and observed folder metadata; page HTML is never stored.
alter table public.ilias_courses add column folders jsonb not null default '[]' check (jsonb_typeof(folders)='array');
alter table public.ilias_courses add column material_sources jsonb not null default '{"lectures":{"status":"pending","url":null},"exercises":{"status":"pending","url":null}}' check (jsonb_typeof(material_sources)='object');

-- Configuration, document reclassification and revision updates share one transaction.
create function public.commit_material_sync_request(owner_id uuid,expected_revision bigint,payload jsonb,documents jsonb,events jsonb,baselines jsonb,request_id uuid,receipt jsonb,folder_inventory jsonb,source_choices jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous jsonb; item jsonb; begin
  perform 1 from public.workspaces where user_id=owner_id for update;
  if request_id is not null then
    select result into previous from public.workspace_requests where user_id=owner_id and id=request_id;
    if previous is not null then return previous; end if;
  end if;
  previous:=public.commit_ilias_sync_request(owner_id,expected_revision,payload,documents,events,baselines,request_id,receipt);
  for item in select value from jsonb_array_elements(folder_inventory) loop
    update public.ilias_courses s set folders=(
      select coalesce(jsonb_agg(f.value order by f.value->>'id'),'[]') from (
        select distinct on (value->>'id') value from jsonb_array_elements((item->'folders') || s.folders) with ordinality
        order by value->>'id',ordinality limit 500
      ) f
    ) where s.user_id=owner_id and s.source_id=item->>'sourceId';
  end loop;
  for item in select value from jsonb_array_elements(source_choices) loop
    update public.ilias_courses set material_sources=item->'materialSources' where user_id=owner_id and source_id=item->>'sourceId' and available;
    if not found then raise exception 'unknown_material_course'; end if;
  end loop;
  return previous;
end $$;
revoke all on function public.commit_material_sync_request(uuid,bigint,jsonb,jsonb,jsonb,jsonb,uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.commit_material_sync_request(uuid,bigint,jsonb,jsonb,jsonb,jsonb,uuid,jsonb,jsonb,jsonb) to service_role;

create or replace function public.reconcile_favourites(owner_id uuid,inventory jsonb,complete boolean,confirmed boolean) returns bigint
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
    else update public.courses set archived_at=null,
      name=case when lower(trim(name)) in ('hilfe','info','inhalt','dashboard') and item->>'title' ~ '^[0-9]{7}[^0-9]'
        then item->>'title' else name end
      where id=target and user_id=owner_id; end if;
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

