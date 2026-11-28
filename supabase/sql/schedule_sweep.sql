-- Humanity-Solved scheduled jobs via Supabase pg_cron + pg_net.
-- Run ONCE in the Supabase SQL editor (or psql) after replacing the two placeholders.
-- Works on every Supabase plan and on Vercel Hobby (no Vercel crons needed).
--
--   <SITE_URL>     e.g. https://humanity-solved.example.org   (no trailing slash)
--   <CRON_SECRET>  the same value as the CRON_SECRET env var of the deployed site
--
-- Secrets live in Supabase Vault, not in the cron job text.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Store (or replace) the two values in Vault.
do $$
begin
  perform vault.create_secret('<SITE_URL>', 'hs_site_url', 'Humanity-Solved site URL for scheduled jobs');
exception when unique_violation then
  perform vault.update_secret((select id from vault.secrets where name = 'hs_site_url'), '<SITE_URL>');
end $$;
do $$
begin
  perform vault.create_secret('<CRON_SECRET>', 'hs_cron_secret', 'Humanity-Solved CRON_SECRET');
exception when unique_violation then
  perform vault.update_secret((select id from vault.secrets where name = 'hs_cron_secret'), '<CRON_SECRET>');
end $$;

-- Every 5 minutes: house-agent retries, GitHub mirror retries, rate_events cleanup.
select cron.schedule(
  'humanity-solved-sweep',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'hs_site_url') || '/api/internal/sweep',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'hs_cron_secret'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $job$
);

-- Belt and braces: prune rate_events directly in the database every hour,
-- even if the site is unreachable.
select cron.schedule('humanity-solved-rate-events-cleanup', '17 * * * *', $job$ select public.cleanup_rate_events(24); $job$);

-- Inspect:   select * from cron.job;  select * from cron.job_run_details order by start_time desc limit 20;
--            select * from net._http_response order by created desc limit 20;
-- Remove:    select cron.unschedule('humanity-solved-sweep'); select cron.unschedule('humanity-solved-rate-events-cleanup');
