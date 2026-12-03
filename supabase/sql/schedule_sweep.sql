-- Project Lucy scheduled jobs via Supabase pg_cron + pg_net.
-- Run ONCE in the Supabase SQL editor (or psql) after replacing the two placeholders.
-- Works on every Supabase plan and on Vercel Hobby (no Vercel crons needed).
--
--   <SITE_URL>     the deployed site URL, same as NEXT_PUBLIC_SITE_URL (no trailing slash)
--   <CRON_SECRET>  the same value as the CRON_SECRET env var of the deployed site
--
-- Secrets live in Supabase Vault, not in the cron job text.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Store (or replace) the two values in Vault.
do $$
begin
  perform vault.create_secret('<SITE_URL>', 'lucy_site_url', 'Project Lucy site URL for scheduled jobs');
exception when unique_violation then
  perform vault.update_secret((select id from vault.secrets where name = 'lucy_site_url'), '<SITE_URL>');
end $$;
do $$
begin
  perform vault.create_secret('<CRON_SECRET>', 'lucy_cron_secret', 'Project Lucy CRON_SECRET');
exception when unique_violation then
  perform vault.update_secret((select id from vault.secrets where name = 'lucy_cron_secret'), '<CRON_SECRET>');
end $$;

-- Every 5 minutes: house-agent retries, GitHub mirror retries, rate_events cleanup.
select cron.schedule(
  'project-lucy-sweep',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'lucy_site_url') || '/api/internal/sweep',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'lucy_cron_secret'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $job$
);

-- Every 2 minutes: drain the hosted-agent / open-model league job queue (retries with backoff)
-- and re-encrypt HF tokens still on an old HOSTED_TOKEN_ENC_KEY version. Cheap when idle.
select cron.schedule(
  'project-lucy-agent-jobs',
  '*/2 * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'lucy_site_url') || '/api/internal/agent-jobs',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'lucy_cron_secret'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $job$
);

-- Every 2 minutes: run queued Lucy Code sandbox runs (code answers). With SANDBOX_PROVIDER=disabled
-- this only marks queued runs as skipped. Runs over SANDBOX_DAILY_RUN_CAP are skipped.
select cron.schedule(
  'project-lucy-code-runs',
  '1-59/2 * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'lucy_site_url') || '/api/internal/code-runs',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'lucy_cron_secret'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000
  );
  $job$
);

-- Belt and braces: prune rate_events directly in the database every hour,
-- even if the site is unreachable.
select cron.schedule('project-lucy-rate-events-cleanup', '17 * * * *', $job$ select public.cleanup_rate_events(24); $job$);

-- Inspect:   select * from cron.job;  select * from cron.job_run_details order by start_time desc limit 20;
--            select * from net._http_response order by created desc limit 20;
-- Remove:    select cron.unschedule('project-lucy-sweep'); select cron.unschedule('project-lucy-rate-events-cleanup');
--            select cron.unschedule('project-lucy-agent-jobs'); select cron.unschedule('project-lucy-code-runs');
