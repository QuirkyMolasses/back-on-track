-- Approved accounts only, also for direct database access.
--
-- The Worker checks account approval on every API request, but a signed-in
-- user also holds a Supabase token that can query tables (or call
-- save_workspace) directly with the public key, skipping the Worker. This
-- restrictive policy closes that path: signed-in users reach their own rows
-- only once the administrator has approved the account.
--
-- The guard is active as soon as any account is approved (the administrator
-- is approved automatically on first access). A database where nobody has
-- been approved, such as a local setup without ADMIN_EMAIL, keeps working
-- as before. The Worker uses the service role, which bypasses these policies.
create function public.account_approved() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(
      select 1 from public.account_approvals
      where user_id = (select auth.uid()) and status = 'approved')
    or not exists(
      select 1 from public.account_approvals where status = 'approved');
$$;
revoke all on function public.account_approved() from public, anon;
grant execute on function public.account_approved() to authenticated;

do $$
declare t text;
begin
  for t in
    select c.relname from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
      and c.relname <> 'account_approvals'
  loop
    execute format(
      'create policy approved_account_only on public.%I as restrictive for all to authenticated using (public.account_approved()) with check (public.account_approved())',
      t);
  end loop;
end $$;
