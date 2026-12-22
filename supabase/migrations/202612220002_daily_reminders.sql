-- Daily check-in reminders. Project content is encrypted in the browser, so
-- the server keeps only whether the reminder is on and when: it sends a
-- generic "your check-in is ready" push; the details appear in the app.
create table public.daily_reminders (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  minute_of_day integer not null default 480 check (minute_of_day between 0 and 1439),
  time_zone text not null default 'Europe/Berlin' check (length(time_zone) between 1 and 64),
  last_sent_on date,
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.daily_reminders enable row level security;
revoke all on public.daily_reminders from public, anon, authenticated;

-- Marks every reminder that is due now as sent today (in its own time zone)
-- and returns the owners with their active push devices. Running it twice
-- the same day returns nothing the second time.
create function public.claim_daily_reminders() returns jsonb
language plpgsql security definer set search_path='' as $$
declare claimed jsonb;
begin
  with due as (
    update public.daily_reminders r
    set last_sent_on = (clock_timestamp() at time zone r.time_zone)::date
    where r.enabled
      and (r.last_sent_on is null
        or r.last_sent_on < (clock_timestamp() at time zone r.time_zone)::date)
      and extract(hour from clock_timestamp() at time zone r.time_zone) * 60
        + extract(minute from clock_timestamp() at time zone r.time_zone)
        >= r.minute_of_day
    returning r.user_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', due.user_id,
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'subscription', s.subscription))
      from public.push_subscriptions s where s.user_id = due.user_id and s.active
    ), '[]'::jsonb)
  )), '[]'::jsonb) into claimed from due;
  return claimed;
end $$;
revoke all on function public.claim_daily_reminders() from public, anon, authenticated;
grant execute on function public.claim_daily_reminders() to service_role;
