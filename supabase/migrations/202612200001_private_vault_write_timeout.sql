-- Encrypted account vaults are written whole on every change (several MB of
-- ciphertext). Through PostgREST the backend inherits the authenticator's 8 s
-- statement timeout, which large vault writes can exceed. Give only the
-- server-side service role (used by the Worker, never by browsers) more time.
alter role service_role set statement_timeout = '60s';

-- Ciphertext does not compress; skip the per-write compression attempt while
-- keeping out-of-line storage. Existing rows are unchanged until rewritten.
alter table public.private_vaults alter column payload set storage external;

notify pgrst, 'reload config';
