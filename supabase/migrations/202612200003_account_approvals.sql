-- Admin approval for signing in. Only the Worker (service role) reads or
-- writes this table; the administrator is identified by the ADMIN_EMAIL
-- Worker secret and is approved automatically on first access.
create table public.account_approvals (
 user_id uuid primary key references auth.users(id) on delete cascade,
 email text not null,
 status text not null check (status in ('pending','approved','rejected')),
 requested_at timestamptz not null default clock_timestamp(),
 decided_at timestamptz,
 decided_by uuid references auth.users(id) on delete set null
);
alter table public.account_approvals enable row level security;
revoke all on public.account_approvals from anon, authenticated;
grant all on public.account_approvals to service_role;
