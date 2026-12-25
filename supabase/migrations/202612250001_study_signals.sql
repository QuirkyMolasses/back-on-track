-- When the running study time ends, so that the Android app can hold back
-- "… wrote to you" while another device runs the timer. The end is encrypted
-- with a key that only the account's vault and its phones hold; the phone
-- reads it with a token of which the server keeps only the hash.
create table public.study_signals (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reader_hash text not null unique check (length(reader_hash) = 43),
  content text not null check (length(content) between 40 and 200),
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.study_signals enable row level security;
revoke all on public.study_signals from public, anon, authenticated;
grant select, insert, update, delete on public.study_signals to service_role;
