-- Run as postgres in Supabase SQL Editor. Additive schema only; users activate encryption in their own browser.
-- Canonical migration: supabase/migrations/202611270001_private_vault.sql
do $bot_upgrade$
declare source_sql text := $bot_source$
-- Client-side encrypted account content. No password, KDF result or content key is stored server-side.
create table public.private_vaults (
 user_id uuid primary key references auth.users(id) on delete cascade,
 revision bigint not null check(revision>0), header jsonb not null, payload jsonb not null,
 active boolean not null default false,
 updated_at timestamptz not null default clock_timestamp()
);
create table public.private_vault_requests (
 user_id uuid not null references auth.users(id) on delete cascade,
 id uuid not null, request_hash text not null, revision bigint not null,
 primary key(user_id,id)
);
alter table public.private_vaults enable row level security;
alter table public.private_vault_requests enable row level security;
revoke all on public.private_vaults,public.private_vault_requests from anon,authenticated;
grant all on public.private_vaults,public.private_vault_requests to service_role;

create function public.private_legacy_export(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t text; rows jsonb; tables jsonb := '{}'::jsonb;
begin
 if exists(select 1 from public.private_vaults where user_id=owner_id and active) then raise exception 'vault_already_active'; end if;
 foreach t in array array['workspaces','courses','categories','learning_items','sync_events','workspace_requests','workspace_conflicts','ilias_integrations','ilias_courses','ilias_documents','ilias_baselines','notification_events','notification_deliveries','ilias_feed_sources','ilias_file_inventories','ilias_file_entries','ilias_file_check_requests','pace_history','pomodoro_accounts','study_intervals','completed_work_events','pomodoro_alerts','habit_accounts','habits','habit_completions','habit_vacations','habit_requests','fitness_accounts','fitness_requests'] loop
  execute format('select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),''[]''::jsonb) from public.%I r where user_id=$1',t) into rows using owner_id;
  tables := tables||jsonb_build_object(t,rows);
 end loop;
 select coalesce(jsonb_agg(to_jsonb(r)-'token_hash' order by r.id),'[]'::jsonb) into rows from public.extension_connections r where user_id=owner_id;
 tables:=tables||jsonb_build_object('extension_connections',rows);
 select coalesce(jsonb_agg(to_jsonb(r)-'subscription'-'endpoint_hash' order by r.id),'[]'::jsonb) into rows from public.push_subscriptions r where user_id=owner_id;
 tables:=tables||jsonb_build_object('push_subscriptions',rows);
 return jsonb_build_object('database',jsonb_build_object('version',1,'tables',tables),'fingerprint',encode(sha256(convert_to(tables::text,'UTF8')),'hex'));
end $$;
create function public.write_private_vault(owner_id uuid,expected_revision bigint,new_header jsonb,new_payload jsonb,request_id uuid,request_hash text,initializing boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare existing public.private_vaults; prior public.private_vault_requests;
begin
 perform pg_advisory_xact_lock(hashtextextended(owner_id::text,129));
 select * into existing from public.private_vaults where user_id=owner_id for update;
 select * into prior from public.private_vault_requests where user_id=owner_id and id=request_id;
 if found then
  if prior.request_hash is distinct from request_hash then raise exception 'vault_request_reused'; end if;
  return to_jsonb(existing)||jsonb_build_object('acknowledged',request_id);
 end if;
 if existing.active and initializing then raise exception 'vault_already_active'; end if;
 if not coalesce(existing.active,false) and not initializing then raise exception 'vault_not_active'; end if;
 if coalesce(existing.revision,0)<>expected_revision then raise exception 'vault_revision_conflict'; end if;
 if jsonb_typeof(new_header)<>'object' or jsonb_typeof(new_payload)<>'object' then raise exception 'invalid_vault_payload'; end if;
 insert into public.private_vaults(user_id,revision,header,payload) values(owner_id,expected_revision+1,new_header,new_payload)
 on conflict(user_id) do update set revision=excluded.revision,header=excluded.header,payload=excluded.payload,updated_at=clock_timestamp()
 returning * into existing;
 insert into public.private_vault_requests values(owner_id,request_id,request_hash,existing.revision);
 return to_jsonb(existing)||jsonb_build_object('acknowledged',request_id);
end $$;
create function public.activate_private_vault(owner_id uuid,expected_revision bigint,legacy_fingerprint text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t text; existing public.private_vaults; exported jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended(owner_id::text,129));
 select * into existing from public.private_vaults where user_id=owner_id for update;
 if existing.user_id is null or existing.revision<>expected_revision then raise exception 'vault_revision_conflict'; end if;
 if existing.active then return to_jsonb(existing); end if;
 lock table public.extension_connections,public.push_subscriptions in share row exclusive mode;
 -- Block concurrent legacy changes while checking the exact migration snapshot and deleting it.
 foreach t in array array['workspaces','courses','categories','learning_items','sync_events','workspace_requests','workspace_conflicts','ilias_integrations','ilias_courses','ilias_documents','ilias_baselines','notification_events','notification_deliveries','ilias_feed_sources','ilias_file_inventories','ilias_file_entries','ilias_file_check_requests','pace_history','pomodoro_accounts','study_intervals','completed_work_events','pomodoro_alerts','habit_accounts','habits','habit_completions','habit_vacations','habit_requests','fitness_accounts','fitness_requests'] loop execute format('lock table public.%I in share row exclusive mode',t); end loop;
 exported := public.private_legacy_export(owner_id);
 if exported->>'fingerprint' is distinct from legacy_fingerprint then raise exception 'vault_legacy_changed'; end if;
 -- Children before parents; cascade remains account-scoped.
 foreach t in array array['fitness_requests','fitness_accounts','habit_requests','habit_vacations','habit_completions','habits','habit_accounts','pomodoro_alerts','completed_work_events','study_intervals','pomodoro_accounts','pace_history','ilias_file_check_requests','ilias_file_entries','ilias_file_inventories','ilias_feed_sources','notification_deliveries','notification_events','ilias_baselines','ilias_documents','ilias_courses','ilias_integrations','workspace_conflicts','workspace_requests','sync_events','learning_items','categories','courses','workspaces'] loop execute format('delete from public.%I where user_id=$1',t) using owner_id; end loop;
 -- Authentication/capability and delivery routing remain usable, without user-written labels.
 update public.extension_connections set label='Encrypted connection' where user_id=owner_id;
 update public.push_subscriptions set label='Encrypted device' where user_id=owner_id;
 update public.private_vaults set active=true,updated_at=clock_timestamp() where user_id=owner_id returning * into existing;
 return to_jsonb(existing);
end $$;
create function public.has_private_vault() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.private_vaults where user_id=(select auth.uid()) and active)
$$;
revoke all on function public.has_private_vault() from public,anon;
grant execute on function public.has_private_vault() to authenticated;
create function public.guard_private_content() returns trigger
language plpgsql security definer set search_path='' as $$
declare owner uuid := coalesce(new.user_id,old.user_id);
begin
 if exists(select 1 from public.private_vaults where user_id=owner and active) then raise exception 'encrypted_content_only'; end if;
 return coalesce(new,old);
end $$;
do $$ declare t text; begin
 foreach t in array array['workspaces','courses','categories','learning_items','sync_events','workspace_requests','workspace_conflicts','ilias_integrations','ilias_courses','ilias_documents','ilias_baselines','notification_events','notification_deliveries','ilias_feed_sources','ilias_file_inventories','ilias_file_entries','ilias_file_check_requests','pace_history','pomodoro_accounts','study_intervals','completed_work_events','pomodoro_alerts','habit_accounts','habits','habit_completions','habit_vacations','habit_requests','fitness_accounts','fitness_requests'] loop
  execute format('create trigger encrypted_content_only before insert or update on public.%I for each row execute function public.guard_private_content()',t);
  execute format('create policy encrypted_content_guard on public.%I as restrictive for all to authenticated using (not public.has_private_vault()) with check (not public.has_private_vault())',t);
 end loop;
end $$;
revoke all on function public.private_legacy_export(uuid),public.write_private_vault(uuid,bigint,jsonb,jsonb,uuid,text,boolean),public.activate_private_vault(uuid,bigint,text),public.guard_private_content() from public,anon,authenticated;
grant execute on function public.private_legacy_export(uuid),public.write_private_vault(uuid,bigint,jsonb,jsonb,uuid,text,boolean),public.activate_private_vault(uuid,bigint,text) to service_role;

create table public.private_vault_inbox (
 user_id uuid not null references auth.users(id) on delete cascade,
 id uuid not null, sequence bigint generated always as identity,
 payload jsonb not null, created_at timestamptz not null default clock_timestamp(),
 primary key(user_id,id)
);
alter table public.private_vault_inbox enable row level security;
revoke all on public.private_vault_inbox from anon,authenticated;
grant all on public.private_vault_inbox to service_role;
grant usage,select on sequence public.private_vault_inbox_sequence_seq to service_role;
create function public.post_private_inbox(owner_id uuid,message_id uuid,message jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare prior public.private_vault_inbox;
begin
 perform 1 from public.private_vaults where user_id=owner_id and active for update;
 if not found then raise exception 'vault_not_active'; end if;
 select * into prior from public.private_vault_inbox where user_id=owner_id and id=message_id;
 if found then
  if prior.payload<>message then raise exception 'private_inbox_id_reused'; end if;
  return jsonb_build_object('queued',true,'id',message_id);
 end if;
 if (select count(*)>=1000 or coalesce(sum(pg_column_size(payload)),0)>50000000 from public.private_vault_inbox where user_id=owner_id) then raise exception 'private_inbox_full'; end if;
 insert into public.private_vault_inbox(user_id,id,payload) values(owner_id,message_id,message);
 return jsonb_build_object('queued',true,'id',message_id);
end $$;
revoke all on function public.post_private_inbox(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.post_private_inbox(uuid,uuid,jsonb) to service_role;
alter table public.private_vaults add column last_push_test_at timestamptz;
create function public.claim_private_push_test(owner_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 update public.private_vaults set last_push_test_at=clock_timestamp()
 where user_id=owner_id and active and (last_push_test_at is null or last_push_test_at<clock_timestamp()-interval '60 seconds');
 if not found then raise exception 'private_push_rate_limit'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',id,'subscription',subscription)) from public.push_subscriptions where user_id=owner_id and active),'[]'::jsonb);
end $$;
revoke all on function public.claim_private_push_test(uuid) from public,anon,authenticated;
grant execute on function public.claim_private_push_test(uuid) to service_role;
$bot_source$;
begin
 perform set_config('lock_timeout','10s',true);
 perform set_config('statement_timeout','60s',true);
 if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'Migration history missing.'; end if;
 lock table supabase_migrations.schema_migrations in exclusive mode;
 if not exists(select 1 from supabase_migrations.schema_migrations where version='202611260001') then raise exception 'Required migration 202611260001 is missing.'; end if;
 if not exists(select 1 from supabase_migrations.schema_migrations where version='202611270001') then
  if to_regclass('public.private_vaults') is not null then raise exception 'Unrecorded private-vault upgrade exists; inspect before applying.'; end if;
  execute source_sql;
 end if;
 if to_regprocedure('public.activate_private_vault(uuid,bigint,text)') is null or to_regprocedure('public.post_private_inbox(uuid,uuid,jsonb)') is null or to_regprocedure('public.claim_private_push_test(uuid)') is null then raise exception 'Private-vault interface missing; migration not recorded.'; end if;
 insert into supabase_migrations.schema_migrations(version) values('202611270001') on conflict(version) do nothing;
end
$bot_upgrade$;
select '202611270001' as migration,exists(select 1 from supabase_migrations.schema_migrations where version='202611270001') as migration_ready;
