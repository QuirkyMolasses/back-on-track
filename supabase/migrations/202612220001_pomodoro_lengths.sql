-- Study blocks can be set to 1–180 minutes (previously fixed at 25), so one
-- recorded interval may now last up to three hours.
alter table public.study_intervals drop constraint study_intervals_check;
alter table public.study_intervals add constraint study_intervals_check
  check (started_ms >= 0 and ended_ms >= started_ms and ended_ms - started_ms <= 10800000);
