-- Keep the latest scan report separate from the last complete comparison baseline.
alter table public.ilias_file_inventories add column last_scan jsonb check(last_scan is null or jsonb_typeof(last_scan)='object');
create function public.commit_file_inventory_details(owner_id uuid,course_source text,expected_revision bigint,request_id uuid,inventory jsonb,candidates jsonb,is_complete boolean,warning text,scan_details jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare receipt jsonb; begin
  perform 1 from public.workspaces where user_id=owner_id for update;
  select result into receipt from public.ilias_file_check_requests where user_id=owner_id and id=request_id;
  if receipt is not null then return receipt; end if;
  receipt:=public.commit_file_inventory(owner_id,course_source,expected_revision,request_id,inventory,candidates,is_complete,warning);
  update public.ilias_file_inventories set last_scan=scan_details where user_id=owner_id and course_source_id=course_source;
  return receipt;
end $$;
create function public.read_file_inventory_details(owner_id uuid,course_source text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'courseSourceId',course_source,
    'baselineAt',(select baseline_at from public.ilias_file_inventories where user_id=owner_id and course_source_id=course_source),
    'latest',(select last_scan from public.ilias_file_inventories where user_id=owner_id and course_source_id=course_source),
    'entries',coalesce((select jsonb_agg(data order by data->>'url') from public.ilias_file_entries where user_id=owner_id and course_source_id=course_source and not missing),'[]')
  );
$$;
revoke all on function public.commit_file_inventory_details(uuid,text,bigint,uuid,jsonb,jsonb,boolean,text,jsonb),public.read_file_inventory_details(uuid,text) from public,anon,authenticated;
grant execute on function public.commit_file_inventory_details(uuid,text,bigint,uuid,jsonb,jsonb,boolean,text,jsonb),public.read_file_inventory_details(uuid,text) to service_role;
