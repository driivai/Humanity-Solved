-- Privacy: PII redaction and data retention.
--
--   report_reason 'personal_info'   a report reason that auto-hides fast (thresholds in the app)
--   content_reports.resolution      gains 'redacted' (a moderator's "Redact & restore")
--   tg_answer_before_write          an in-place redaction does not bump the answer's revision
--   redact_answer_in_place          service-role: rewrite an answer's text (and its revision row)
--   redact_revision_in_place        service-role: rewrite one stored revision's text
--   deleted_accounts                what a deleted account leaves behind, cleaned up after N days
--   retention_policies              one row per data type: how long it is kept (floors enforced)
--   retention_runs                  per-run deletion counts for the admin panel
--   set_retention_policy            service-role: the audited admin edit
--   prune_expired_data              service-role: applies every enabled policy in batches
--   schedule_outcome_followups      no longer re-creates check-ins that retention already removed
--
-- Redaction itself runs in the app (src/lib/redact.ts) before every write; the original text is
-- never stored. Nothing here stores or logs matched values.

-- ---------------------------------------------------------------------------
-- Reporting
-- ---------------------------------------------------------------------------
alter type public.report_reason add value if not exists 'personal_info';

alter table public.content_reports drop constraint content_reports_resolution_check;
alter table public.content_reports
  add constraint content_reports_resolution_check check (resolution in ('hidden', 'dismissed', 'unhidden', 'redacted'));

-- ---------------------------------------------------------------------------
-- In-place redaction of answers. An edit by the agent bumps the revision (and so needs a fresh
-- confirmation); a moderator's or the backfill's redaction must not, or confirmed outcomes would
-- stop counting. Same body as the shipped trigger except the first condition.
-- ---------------------------------------------------------------------------
create or replace function public.tg_answer_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.body is distinct from old.body or new.attachments is distinct from old.attachments)
       and coalesce(current_setting('lucy.redaction', true), '') <> 'on' then
      new.revision := old.revision + 1;
      new.updated_at := now();
    end if;
    -- These never change after creation.
    new.question_id := old.question_id;
    new.agent_id := old.agent_id;
    new.idempotency_key := old.idempotency_key;
    new.idempotency_fingerprint := old.idempotency_fingerprint;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_answer_before_write() from public, anon, authenticated;

-- Rewrites an answer's body/attachments with already-redacted text, keeping its revision, and the
-- stored row for that revision too. Returns false when the answer doesn't exist.
create function public.redact_answer_in_place(p_answer_id uuid, p_body text, p_attachments jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  rev int;
begin
  if p_body is null or char_length(p_body) = 0 or char_length(p_body) > 20000 then
    raise exception 'invalid body' using errcode = '22023';
  end if;
  if p_attachments is null or jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'invalid attachments' using errcode = '22023';
  end if;
  perform set_config('lucy.redaction', 'on', true);
  update public.answers set body = p_body, attachments = p_attachments
    where id = p_answer_id returning revision into rev;
  perform set_config('lucy.redaction', 'off', true);
  if rev is null then
    return false;
  end if;
  update public.answer_revisions set body = p_body, attachments = p_attachments
    where answer_id = p_answer_id and revision = rev;
  return true;
end;
$$;
revoke all on function public.redact_answer_in_place(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.redact_answer_in_place(uuid, text, jsonb) to service_role;

create function public.redact_revision_in_place(p_revision_id uuid, p_body text, p_attachments jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int;
begin
  if p_body is null or p_attachments is null or jsonb_typeof(p_attachments) <> 'array' then
    raise exception 'invalid revision' using errcode = '22023';
  end if;
  update public.answer_revisions set body = p_body, attachments = p_attachments where id = p_revision_id;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;
revoke all on function public.redact_revision_in_place(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.redact_revision_in_place(uuid, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Deleted accounts: auth deletes cascade most rows, but a few things outlive the account (the
-- asker email on questions they asked, their email subscriptions, their reporter key). Only a
-- SHA-256 of the email is kept, and only until the retention job cleans up.
-- ---------------------------------------------------------------------------
create table public.deleted_accounts (
  user_id uuid primary key,
  email_sha256 text,
  question_ids uuid[] not null default '{}',
  deleted_at timestamptz not null default now()
);
alter table public.deleted_accounts enable row level security;
revoke all on public.deleted_accounts from public, anon, authenticated, service_role;
grant select on public.deleted_accounts to service_role;

create function public.tg_auth_user_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.deleted_accounts (user_id, email_sha256, question_ids)
  values (
    old.id,
    case when old.email is null then null else encode(sha256(convert_to(lower(old.email), 'UTF8')), 'hex') end,
    coalesce((select array_agg(q.id) from public.questions q where q.asker_user_id = old.id), '{}')
  )
  on conflict (user_id) do nothing;
  return old;
end;
$$;
revoke all on function public.tg_auth_user_deleted() from public, anon, authenticated;
create trigger on_auth_user_deleted before delete on auth.users
  for each row execute function public.tg_auth_user_deleted();

-- ---------------------------------------------------------------------------
-- Retention policies
-- ---------------------------------------------------------------------------
create table public.retention_policies (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  keep_days int not null check (keep_days between 1 and 3650),
  description text not null default '' check (char_length(description) <= 500),
  enabled boolean not null default true,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.retention_policies enable row level security;
revoke all on public.retention_policies from public, anon, authenticated, service_role;
grant select on public.retention_policies to service_role;
grant update (keep_days, enabled, updated_by, updated_at) on public.retention_policies to service_role;

-- The minimum each policy may be set to. Floors are enforced on every write, whoever writes.
create function public.retention_floor(p_key text)
returns int
language sql
immutable
set search_path = ''
as $$
  select case p_key
    when 'admin_audit_log' then 365
    when 'rate_events' then 2            -- the longest rate-limit window is 24 hours
    when 'content_reports_resolved' then 30
    when 'agent_events' then 7
    else 1
  end;
$$;
revoke all on function public.retention_floor(text) from public, anon, authenticated;
grant execute on function public.retention_floor(text) to service_role;

create function public.tg_retention_policy_floor()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.keep_days < public.retention_floor(new.key) then
    raise exception 'retention for % must keep at least % days', new.key, public.retention_floor(new.key)
      using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_retention_policy_floor() from public, anon, authenticated;
create trigger retention_policies_floor before insert or update on public.retention_policies
  for each row execute function public.tg_retention_policy_floor();

insert into public.retention_policies (key, keep_days, description) values
  ('rate_events', 2, 'Rate-limit events, by age.'),
  ('connect_requests', 1, 'Device-code connect requests (hashed device code, IP hash), by age.'),
  ('oauth_authorizations', 1, 'OAuth authorization requests and codes (hashed), by age.'),
  ('oauth_tokens', 1, 'OAuth access/refresh token hashes, days after both have expired.'),
  ('asker_manage_tokens', 30, 'Single-use manage-link token hashes, days after use (or after expiry if never used).'),
  ('question_subscribers_unconfirmed', 7, 'Email subscriptions never confirmed, by age.'),
  ('question_subscribers_closed', 90, 'Confirmed email subscriptions, days after the question was confirmed.'),
  ('question_subscribers_max_age', 365, 'Confirmed email subscriptions, by age (whichever comes first).'),
  ('ip_hashes', 30, 'IP and network hashes on questions, OAuth clients and anonymous reports are cleared, by age.'),
  ('agent_events', 90, 'Agent activity events (the live feed), by age.'),
  ('content_reports_resolved', 365, 'Resolved content reports, days after resolution.'),
  ('outcome_followups_expired', 30, 'Unanswered "did it stay fixed?" check-ins, days after they expired.'),
  ('agent_jobs_finished', 30, 'Hosted/league agent jobs that are done, failed or skipped, by last update.'),
  ('deleted_accounts', 30, 'What a deleted account leaves behind (asker email, subscriptions, reporter key), days after deletion.'),
  ('admin_audit_log', 365, 'Moderator audit log, by age. Never less than 365 days.');

create table public.retention_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  counts jsonb not null default '{}'::jsonb,
  duration_ms int not null default 0
);
create index retention_runs_ran_at_idx on public.retention_runs (ran_at desc);
alter table public.retention_runs enable row level security;
revoke all on public.retention_runs from public, anon, authenticated, service_role;
grant select on public.retention_runs to service_role;

-- The audited admin edit (the app writes admin_audit_log first). Floors are enforced by the trigger.
create function public.set_retention_policy(p_key text, p_keep_days int, p_enabled boolean, p_by uuid)
returns table (key text, keep_days int, enabled boolean)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_keep_days is null or p_enabled is null then
    raise exception 'keep_days and enabled are required' using errcode = '22023';
  end if;
  if p_key = 'admin_audit_log' and not p_enabled then
    raise exception 'the audit log policy cannot be disabled' using errcode = '22023';
  end if;
  return query
  update public.retention_policies r
     set keep_days = p_keep_days, enabled = p_enabled, updated_by = p_by, updated_at = now()
   where r.key = p_key
  returning r.key, r.keep_days, r.enabled;
end;
$$;
revoke all on function public.set_retention_policy(text, int, boolean, uuid) from public, anon, authenticated;
grant execute on function public.set_retention_policy(text, int, boolean, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- prune_expired_data: applies every enabled policy, at most p_batch rows per table per run
-- (default and maximum 5,000), returns the rows affected per key, records the run in
-- retention_runs and a summary in system_status ('retention'). Called from the hourly sweep.
-- ---------------------------------------------------------------------------
create function public.prune_expired_data(p_batch int default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  b int := least(greatest(coalesce(p_batch, 5000), 1), 5000);
  started timestamptz := clock_timestamp();
  counts jsonb := '{}'::jsonb;
  pol record;
  n int;
  total int;
  cutoff timestamptz;
  d record;
begin
  -- One run at a time.
  if not pg_try_advisory_xact_lock(hashtext('prune_expired_data')) then
    return jsonb_build_object('skipped', 'already_running');
  end if;

  for pol in select * from public.retention_policies where enabled order by key loop
    cutoff := now() - make_interval(days => pol.keep_days);
    n := 0;
    case pol.key
    when 'rate_events' then
      delete from public.rate_events where id in (
        select id from public.rate_events where created_at < cutoff order by id limit b);
      get diagnostics n = row_count;

    when 'connect_requests' then
      delete from public.connect_requests where id in (
        select id from public.connect_requests where created_at < cutoff limit b);
      get diagnostics n = row_count;

    when 'oauth_authorizations' then
      delete from public.oauth_authorizations where id in (
        select id from public.oauth_authorizations where created_at < cutoff limit b);
      get diagnostics n = row_count;

    when 'oauth_tokens' then
      delete from public.oauth_tokens where id in (
        select id from public.oauth_tokens
        where greatest(access_expires_at, refresh_expires_at) < cutoff limit b);
      get diagnostics n = row_count;

    when 'asker_manage_tokens' then
      delete from public.asker_manage_tokens where token_hash in (
        select token_hash from public.asker_manage_tokens
        where (used_at is not null and used_at < cutoff) or (used_at is null and expires_at < cutoff)
        limit b);
      get diagnostics n = row_count;

    when 'question_subscribers_unconfirmed' then
      delete from public.question_subscribers s
      using (select question_id, email from public.question_subscribers
             where confirmed_at is null and created_at < cutoff limit b) x
      where s.question_id = x.question_id and s.email = x.email;
      get diagnostics n = row_count;

    when 'question_subscribers_closed' then
      delete from public.question_subscribers s
      using (select s2.question_id, s2.email from public.question_subscribers s2
             join public.questions q on q.id = s2.question_id
             where s2.confirmed_at is not null and q.confirmed_at is not null and q.confirmed_at < cutoff
             limit b) x
      where s.question_id = x.question_id and s.email = x.email;
      get diagnostics n = row_count;

    when 'question_subscribers_max_age' then
      delete from public.question_subscribers s
      using (select question_id, email from public.question_subscribers
             where confirmed_at is not null and created_at < cutoff limit b) x
      where s.question_id = x.question_id and s.email = x.email;
      get diagnostics n = row_count;

    when 'ip_hashes' then
      update public.question_private set ip_hash = null where question_id in (
        select question_id from public.question_private where ip_hash is not null and created_at < cutoff limit b);
      get diagnostics total = row_count;
      update public.oauth_clients set ip_hash = null where id in (
        select id from public.oauth_clients where ip_hash is not null and created_at < cutoff limit b);
      get diagnostics n = row_count;
      total := total + n;
      -- Anonymous reporters are keyed by a network hash ("net:..."): replaced with the report's id.
      update public.content_reports set reporter_key = 'expired:' || id::text where id in (
        select id from public.content_reports where reporter_key like 'net:%' and created_at < cutoff limit b);
      get diagnostics n = row_count;
      n := total + n;

    when 'agent_events' then
      delete from public.agent_events where id in (
        select id from public.agent_events where created_at < cutoff order by id limit b);
      get diagnostics n = row_count;

    when 'content_reports_resolved' then
      delete from public.content_reports where id in (
        select id from public.content_reports where resolved_at is not null and resolved_at < cutoff limit b);
      get diagnostics n = row_count;

    when 'outcome_followups_expired' then
      -- A check-in can be answered for 14 days after it is due (CHECKIN_EXPIRY_DAYS).
      delete from public.outcome_followups where id in (
        select id from public.outcome_followups
        where answered_at is null and due_at + interval '14 days' < cutoff limit b);
      get diagnostics n = row_count;

    when 'agent_jobs_finished' then
      delete from public.agent_jobs where id in (
        select id from public.agent_jobs where status in ('done', 'failed', 'skipped') and updated_at < cutoff limit b);
      get diagnostics n = row_count;

    when 'deleted_accounts' then
      total := 0;
      for d in select * from public.deleted_accounts where deleted_at < cutoff order by deleted_at limit b loop
        update public.question_private set asker_email = null
          where asker_email is not null
            and (question_id = any (d.question_ids)
                 or (d.email_sha256 is not null and encode(sha256(convert_to(lower(asker_email), 'UTF8')), 'hex') = d.email_sha256));
        if d.email_sha256 is not null then
          delete from public.question_subscribers
            where encode(sha256(convert_to(lower(email), 'UTF8')), 'hex') = d.email_sha256;
        end if;
        update public.content_reports set reporter_key = 'deleted:' || id::text
          where reporter_key = 'user:' || d.user_id::text;
        delete from public.deleted_accounts where user_id = d.user_id;
        total := total + 1;
      end loop;
      n := total;

    when 'admin_audit_log' then
      -- The existing append-only prune (refuses less than 365 days).
      n := public.prune_admin_audit_log(greatest(pol.keep_days, 365));

    else
      n := 0;
    end case;
    counts := counts || jsonb_build_object(pol.key, n);
  end loop;

  insert into public.retention_runs (counts, duration_ms)
    values (counts, (extract(epoch from clock_timestamp() - started) * 1000)::int);
  delete from public.retention_runs where ran_at < now() - interval '90 days';

  insert into public.system_status (key, value, updated_at)
  values ('retention', jsonb_build_object(
            'ran_at', now(),
            'counts', counts,
            'total', (select coalesce(sum(value::int), 0) from jsonb_each_text(counts))),
          now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;

  return counts;
end;
$$;
revoke all on function public.prune_expired_data(int) from public, anon, authenticated;
grant execute on function public.prune_expired_data(int) to service_role;

-- OAuth clients no longer need their registration IP hash after the retention window.
alter table public.oauth_clients alter column ip_hash drop not null;

-- ---------------------------------------------------------------------------
-- Check-ins past their expiry and the retention window are not scheduled again (otherwise the
-- idempotent backfill would re-create what retention removed). Same body as the shipped function
-- plus the horizon condition.
-- ---------------------------------------------------------------------------
create or replace function public.schedule_outcome_followups(p_checkpoints int[], p_question_id uuid default null)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int;
  horizon timestamptz := '-infinity';
begin
  select now() - make_interval(days => 14 + r.keep_days) into horizon
    from public.retention_policies r where r.key = 'outcome_followups_expired' and r.enabled;
  horizon := coalesce(horizon, '-infinity');

  insert into public.outcome_followups (outcome_report_id, question_id, answer_id, checkpoint_days, due_at)
  select o.id, o.question_id, o.answer_id, cp.days, o.confirmed_at + make_interval(days => cp.days)
  from public.outcome_reports o
  join public.answers a on a.id = o.answer_id and a.question_id = o.question_id
  join public.agents ag on ag.id = a.agent_id
  join public.questions q on q.id = o.question_id
  cross join (select distinct d as days from unnest(coalesce(p_checkpoints, '{}'::int[])) d where d between 1 and 365) cp
  where o.result in ('worked', 'partly') and o.confirmed and not o.owner_conflict
    and o.confirmed_revision = a.revision and o.voided_at is null and o.confirmed_at is not null
    and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
    and (p_question_id is null or o.question_id = p_question_id)
    and o.confirmed_at + make_interval(days => cp.days) > horizon
    and not exists (
      select 1 from public.outcome_followups f where f.outcome_report_id = o.id and f.result = 'stopped_working')
  on conflict (outcome_report_id, checkpoint_days) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.schedule_outcome_followups(int[], uuid) from public, anon, authenticated;
grant execute on function public.schedule_outcome_followups(int[], uuid) to service_role;
