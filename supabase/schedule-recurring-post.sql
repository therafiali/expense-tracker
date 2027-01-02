-- Schedules the recurring-post edge function daily at 00:05 UTC using pg_cron
-- + pg_net. Run ONCE in the Supabase SQL Editor (it connects to the `postgres`
-- database, which is where pg_cron jobs must live).
--
-- BEFORE RUNNING: replace <PROJECT-REF> and <SERVICE_ROLE_KEY>.
-- (If you already trigger tip-dispatch with an external scheduler, you can skip
-- this file and just duplicate that trigger pointing at
-- https://<PROJECT-REF>.supabase.co/functions/v1/recurring-post with the same
-- bearer credential.)
--
-- Safe to re-run: `create extension if not exists` is a no-op when already
-- installed, and cron.schedule with an existing jobname UPDATEs the schedule
-- instead of duplicating it.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'aco-recurring-post',
  '5 0 * * *',
  $$
  select net.http_post(
    url => 'https://<PROJECT-REF>.supabase.co/functions/v1/recurring-post',
    body => '{}',
    headers => jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <SERVICE_ROLE_KEY>'
    ),
    timeout_milliseconds => 30000
  );
  $$
);

-- ─── Verification ─────────────────────────────────────────────────────────────
-- Schedule registered?
--   select jobname, schedule, active from cron.job where jobname = 'aco-recurring-post';
--
-- Recent runs (wait for 00:05 UTC, or check right after creating):
--   select runid, status, return_message
--   from cron.job_run_details
--   where jobid = (select jobid from cron.job where jobname = 'aco-recurring-post')
--   order by start_time desc limit 5;
--
-- To remove the schedule:
--   select cron.unschedule('aco-recurring-post');
