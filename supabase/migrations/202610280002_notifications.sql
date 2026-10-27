create table public.ilias_integrations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  rules jsonb not null default '[]' check(jsonb_typeof(rules)='array' and jsonb_array_length(rules)<=100),
  notifications jsonb not null default '{"enabled":false,"desktop":false,"push":false,"previews":false,"categories":[]}',
  automatic boolean not null default false,interval_minutes integer not null default 360 check(interval_minutes between 60 and 1440),
  last_checked_at timestamptz,last_success_at timestamptz,last_error text,
  discovery_coverage text not null default 'visible-only' check(discovery_coverage in ('memberships','visible-only')),updated_at timestamptz not null default now()
);
create table public.ilias_courses (
  user_id uuid not null references auth.users(id) on delete cascade,source_id text not null check(source_id ~ '^kit:crs:[0-9]+$'),
  title text not null check(length(title) between 1 and 300),url text not null check(url ~ '^https://ilias\.studium\.kit\.edu/goto\.php/crs/[0-9]+$'),
  course_id uuid,selected boolean not null default false,notify boolean not null default true,available boolean not null default true,last_seen_at timestamptz not null default now(),
  primary key(user_id,source_id),foreign key(course_id,user_id) references public.courses(id,user_id) on delete set null(course_id)
);
create table public.ilias_documents (
  user_id uuid not null references auth.users(id) on delete cascade,course_source_id text not null,source_id text not null check(length(source_id) between 1 and 200),
  course_id uuid,data jsonb not null check(jsonb_typeof(data)='object'),primary key(user_id,course_source_id,source_id),
  foreign key(user_id,course_source_id) references public.ilias_courses(user_id,source_id) on delete cascade,
  foreign key(course_id,user_id) references public.courses(id,user_id) on delete set null(course_id)
);
create index ilias_documents_course on public.ilias_documents(user_id,course_id);
create table public.ilias_baselines (
  user_id uuid not null references auth.users(id) on delete cascade,course_source_id text not null,source_key text not null,
  established_at timestamptz not null,last_checked_at timestamptz not null,primary key(user_id,course_source_id,source_key),
  foreign key(user_id,course_source_id) references public.ilias_courses(user_id,source_id) on delete cascade
);
create table public.extension_connections (
  id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,extension_id text not null check(extension_id ~ '^[a-p]{32}$'),label text not null check(length(label) between 1 and 100),
  created_at timestamptz not null default now(),expires_at timestamptz not null default now()+interval '90 days',last_used_at timestamptz,revoked boolean not null default false
);
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id) on delete cascade,
  endpoint_hash text not null unique,subscription jsonb not null check(jsonb_typeof(subscription)='object'),label text not null check(length(label) between 1 and 100),active boolean not null default true,
  created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(id,user_id)
);
create index push_subscriptions_user on public.push_subscriptions(user_id,active);
create table public.notification_events (
  id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id) on delete cascade,event_key text not null check(length(event_key)<=500),course_id uuid,
  course_source_id text,document_source_id text,title text not null check(length(title)<=300),category text not null check(length(category)<=100),
  url text not null check(url ~ '^https://ilias\.studium\.kit\.edu/(goto\.php/[a-z]+/[0-9]+|)$'),
  deliver_push boolean not null default false,desktop boolean not null default false,previews boolean not null default false,created_at timestamptz not null default now(),read_at timestamptz,
  unique(user_id,event_key),unique(id,user_id),foreign key(course_id,user_id) references public.courses(id,user_id) on delete set null(course_id)
);
create index notification_events_user_time on public.notification_events(user_id,created_at desc);
create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id) on delete cascade,event_id uuid not null,device_id uuid not null,
  status text not null default 'pending' check(status in ('pending','sending','retry','sent','expired','failed','skipped')),attempts integer not null default 0 check(attempts between 0 and 10),
  next_attempt_at timestamptz not null default now(),lease_until timestamptz,lease_token uuid,last_status integer,last_error text,updated_at timestamptz not null default now(),
  foreign key(event_id,user_id) references public.notification_events(id,user_id) on delete cascade,
  foreign key(device_id,user_id) references public.push_subscriptions(id,user_id) on delete cascade,unique(event_id,device_id)
);
create index notification_deliveries_due on public.notification_deliveries(status,next_attempt_at);
create table public.ilias_feed_sources (
  id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id) on delete cascade,course_source_id text not null,url_ciphertext text not null,enabled boolean not null default true,
  created_at timestamptz not null default now(),next_check_at timestamptz not null default now(),last_checked_at timestamptz,last_success_at timestamptz,last_error text,
  etag text,last_modified text,failures integer not null default 0,lease_until timestamptz,
  foreign key(user_id,course_source_id) references public.ilias_courses(user_id,source_id) on delete cascade
);
create unique index one_feed_per_course on public.ilias_feed_sources(user_id,course_source_id);
do $$ declare t text;begin
  foreach t in array array['ilias_integrations','ilias_courses','ilias_documents','ilias_baselines','extension_connections','push_subscriptions','notification_events','notification_deliveries','ilias_feed_sources'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy own_read on public.%I for select to authenticated using ((select auth.uid())=user_id)',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    if t not in ('extension_connections','ilias_feed_sources') then execute format('grant select on public.%I to authenticated',t);end if;
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;
create function public.enqueue_push() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.deliver_push then
    insert into public.notification_deliveries(user_id,event_id,device_id)
      select new.user_id,new.id,s.id from public.push_subscriptions s where s.user_id=new.user_id and s.active and s.created_at<=new.created_at on conflict do nothing;
  end if;return new;
end $$;
create trigger notification_outbox after insert on public.notification_events for each row execute function public.enqueue_push();
revoke all on function public.enqueue_push() from public,anon,authenticated;
create function public.read_sync_workspace(owner_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform set_config('request.jwt.claim.sub',owner_id::text,true);return public.load_workspace();
end $$;
create function public.commit_ilias_sync(owner_id uuid,expected_revision bigint,payload jsonb,documents jsonb,events jsonb,baselines jsonb) returns bigint
language plpgsql security definer set search_path='' as $$
declare r bigint;d jsonb;e jsonb;b jsonb;
begin
  perform set_config('request.jwt.claim.sub',owner_id::text,true);r:=public.save_workspace(payload,expected_revision);
  for d in select value from jsonb_array_elements(documents) loop
    insert into public.ilias_documents(user_id,course_source_id,source_id,course_id,data) values(owner_id,d->>'courseSourceId',d->>'id',(d->>'courseId')::uuid,d)
    on conflict(user_id,course_source_id,source_id) do update set data=excluded.data,course_id=excluded.course_id;
    update public.ilias_courses set course_id=(d->>'courseId')::uuid where user_id=owner_id and source_id=d->>'courseSourceId';
  end loop;
  for e in select value from jsonb_array_elements(events) loop
    insert into public.notification_events(id,user_id,event_key,course_id,course_source_id,document_source_id,title,category,url,created_at,deliver_push,desktop,previews)
    values((e->>'id')::uuid,owner_id,e->>'key',(e->>'courseId')::uuid,e->>'courseSourceId',e->>'documentSourceId',e->>'title',e->>'category',e->>'url',(e->>'createdAt')::timestamptz,(e->>'deliverPush')::boolean,(e->>'desktop')::boolean,(e->>'previews')::boolean) on conflict(user_id,event_key) do nothing;
  end loop;
  for b in select value from jsonb_array_elements(baselines) loop
    insert into public.ilias_baselines(user_id,course_source_id,source_key,established_at,last_checked_at)
    values(owner_id,b->>'courseSourceId',b->>'sourceKey',(b->>'at')::timestamptz,(b->>'at')::timestamptz)
    on conflict(user_id,course_source_id,source_key) do update set last_checked_at=excluded.last_checked_at;
  end loop;return r;
end $$;
create function public.claim_push_jobs(batch_size integer default 20) returns setof jsonb
language plpgsql security definer set search_path='' as $$
declare job public.notification_deliveries;
begin
  for job in update public.notification_deliveries d set status='sending',attempts=d.attempts+1,lease_until=now()+interval '5 minutes',lease_token=gen_random_uuid(),updated_at=now()
    where d.id in(select p.id from public.notification_deliveries p join public.push_subscriptions s on s.id=p.device_id where s.active and p.attempts<5 and p.next_attempt_at<=now() and (p.status in ('pending','retry') or p.status='sending' and p.lease_until<now()) order by p.next_attempt_at limit least(greatest(batch_size,1),50) for update of p skip locked)
    returning d.* loop
      return next (select jsonb_build_object('delivery',to_jsonb(job),'event',to_jsonb(e),'device',to_jsonb(s)) from public.notification_events e,public.push_subscriptions s where e.id=job.event_id and s.id=job.device_id);
  end loop;
end $$;
create function public.claim_feed_jobs() returns setof public.ilias_feed_sources language sql security definer set search_path='' as $$
  update public.ilias_feed_sources set lease_until=now()+interval '5 minutes' where id in(select id from public.ilias_feed_sources where enabled and next_check_at<=now() and (lease_until is null or lease_until<now()) order by next_check_at limit 1 for update skip locked) returning *;
$$;
revoke all on function public.read_sync_workspace(uuid),public.commit_ilias_sync(uuid,bigint,jsonb,jsonb,jsonb,jsonb),public.claim_push_jobs(integer),public.claim_feed_jobs() from public,anon,authenticated;
grant execute on function public.read_sync_workspace(uuid),public.commit_ilias_sync(uuid,bigint,jsonb,jsonb,jsonb,jsonb),public.claim_push_jobs(integer),public.claim_feed_jobs() to service_role;
