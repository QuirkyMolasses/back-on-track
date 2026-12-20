-- Chunked encrypted vaults: a save uploads only new ciphertext chunks plus a
-- small encrypted manifest. Chunk IDs are opaque keyed hashes; the server
-- cannot read chunks or the manifest. Existing single-ciphertext vaults keep
-- working and convert on their next chunked save.
create table public.private_vault_chunks (
 user_id uuid not null references auth.users(id) on delete cascade,
 id text not null check (id ~ '^[A-Za-z0-9_-]{43}$'),
 payload jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key (user_id, id)
);
alter table public.private_vault_chunks enable row level security;
alter table public.private_vault_chunks alter column payload set storage external;
revoke all on public.private_vault_chunks from anon, authenticated;
grant all on public.private_vault_chunks to service_role;

create function public.write_private_vault_chunks(
 owner_id uuid, expected_revision bigint, new_header jsonb, new_payload jsonb,
 new_chunks jsonb, live_chunks jsonb, request_id uuid, request_hash text
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare existing public.private_vaults; prior public.private_vault_requests; present integer; live_ids text[];
begin
 perform pg_advisory_xact_lock(hashtextextended(owner_id::text,129));
 select * into existing from public.private_vaults where user_id=owner_id for update;
 select * into prior from public.private_vault_requests where user_id=owner_id and id=request_id;
 if found then
  if prior.request_hash is distinct from request_hash then raise exception 'vault_request_reused'; end if;
  return to_jsonb(existing)||jsonb_build_object('acknowledged',request_id);
 end if;
 if not coalesce(existing.active,false) then raise exception 'vault_not_active'; end if;
 if existing.revision<>expected_revision then raise exception 'vault_revision_conflict'; end if;
 if jsonb_typeof(new_header)<>'object' or jsonb_typeof(new_payload)<>'object' or jsonb_typeof(new_chunks)<>'array' or jsonb_typeof(live_chunks)<>'array' then raise exception 'invalid_vault_payload'; end if;
 live_ids := array(select jsonb_array_elements_text(live_chunks));
 insert into public.private_vault_chunks(user_id,id,payload)
 select owner_id, c->>'id', c->'payload' from jsonb_array_elements(new_chunks) c
 on conflict (user_id,id) do nothing;
 -- Every chunk the manifest references must be stored before it becomes current.
 select count(*) into present from public.private_vault_chunks
 where user_id=owner_id and id = any(live_ids);
 if present <> (select count(distinct x) from unnest(live_ids) x) then raise exception 'vault_chunks_missing'; end if;
 delete from public.private_vault_chunks where user_id=owner_id and not (id = any(live_ids));
 update public.private_vaults set revision=expected_revision+1, header=new_header, payload=new_payload, updated_at=clock_timestamp()
 where user_id=owner_id returning * into existing;
 insert into public.private_vault_requests values(owner_id,request_id,request_hash,existing.revision);
 return to_jsonb(existing)||jsonb_build_object('acknowledged',request_id);
end $$;
revoke all on function public.write_private_vault_chunks(uuid,bigint,jsonb,jsonb,jsonb,jsonb,uuid,text) from public, anon, authenticated;
grant execute on function public.write_private_vault_chunks(uuid,bigint,jsonb,jsonb,jsonb,jsonb,uuid,text) to service_role;
