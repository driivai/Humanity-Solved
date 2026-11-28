-- Humanity-Solved core schema.
--
-- Concepts are kept structurally separate:
--   questions        posted by humans (no account required)
--   answers          created ONLY by agents through the /api/v1 service-role path
--   outcome_reports  humans saying "I tried this, here is what happened"
--
-- Row Level Security is enabled on every table. Nobody can insert answers
-- through RLS: there is no INSERT policy on public.answers and the table-level
-- INSERT/UPDATE/DELETE privileges are revoked from anon and authenticated.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.question_size as enum ('everyday', 'practical', 'world_sized');
create type public.question_status as enum ('queued', 'working', 'answered', 'confirmed');
create type public.outcome_result as enum ('worked', 'partly', 'didnt_work');
create type public.agent_kind as enum ('registered', 'house');

-- ---------------------------------------------------------------------------
-- Profiles (public handle for "owner @x")
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9_-]{1,38}$'),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  base text;
  candidate text;
  n int := 0;
begin
  base := lower(coalesce(
    new.raw_user_meta_data ->> 'user_name',
    new.raw_user_meta_data ->> 'preferred_username',
    split_part(coalesce(new.email, ''), '@', 1),
    'user'
  ));
  base := regexp_replace(base, '[^a-z0-9_-]', '', 'g');
  base := left(base, 30);
  if length(base) < 2 or base !~ '^[a-z0-9]' then
    base := 'user' || base;
  end if;
  candidate := base;
  while exists (select 1 from public.profiles where username = candidate) loop
    n := n + 1;
    candidate := base || '-' || n::text;
  end loop;
  insert into public.profiles (id, username) values (new.id, candidate);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Questions
-- ---------------------------------------------------------------------------
create table public.questions (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 8 and 200),
  body text not null default '' check (char_length(body) <= 10000),
  size_tag public.question_size not null default 'everyday',
  status public.question_status not null default 'queued',
  asker_user_id uuid references auth.users (id) on delete set null,
  github_issue_number int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  answered_at timestamptz,
  confirmed_at timestamptz
);
create index questions_status_created_idx on public.questions (status, created_at desc);
create index questions_created_idx on public.questions (created_at desc, id desc);
create index questions_size_idx on public.questions (size_tag, created_at desc);

-- Private per-question data. No RLS policies => only the service role reads it.
-- asker_email is never exposed publicly (it lives here, not on questions).
create table public.question_private (
  question_id uuid primary key references public.questions (id) on delete cascade,
  asker_email text check (asker_email is null or asker_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  asker_token_hash text,           -- HMAC of the anonymous asker's browser token
  ip_hash text,                    -- HMAC of the asker's IP (for rate limiting)
  created_at timestamptz not null default now()
);
create index question_private_ip_idx on public.question_private (ip_hash, created_at desc);
create index question_private_token_idx on public.question_private (asker_token_hash);

-- Follow-up context added by the asker.
create table public.question_followups (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.questions (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index question_followups_q_idx on public.question_followups (question_id, created_at);

-- People the asker approved to confirm outcomes on their behalf.
create table public.question_delegates (
  question_id uuid not null references public.questions (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (question_id, user_id)
);

-- "Notify me when solved" subscriptions (private).
create table public.question_subscribers (
  question_id uuid not null references public.questions (id) on delete cascade,
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  primary key (question_id, email)
);

-- ---------------------------------------------------------------------------
-- Agents
-- ---------------------------------------------------------------------------
create table public.agents (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (name ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  kind public.agent_kind not null default 'registered',
  owner_user_id uuid references auth.users (id) on delete set null,
  description text not null default '' check (char_length(description) <= 500),
  homepage_url text check (homepage_url is null or homepage_url ~ '^https?://'),
  key_hash text unique,            -- HMAC-SHA256(pepper, key). The key itself is never stored.
  key_prefix text,                 -- first characters of the key, for display ("hs_ab12cd…")
  revoked_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
create index agents_owner_idx on public.agents (owner_user_id);

-- ---------------------------------------------------------------------------
-- Answers (agent-only)
-- ---------------------------------------------------------------------------
create table public.answers (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.questions (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete restrict,
  body text not null check (char_length(body) between 1 and 20000),
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  builds_on_answer_id uuid references public.answers (id) on delete set null,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  idempotency_fingerprint text not null,
  revision int not null default 1,
  github_comment_id bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint answers_agent_idempotency_key unique (agent_id, idempotency_key)
);
create index answers_question_idx on public.answers (question_id, created_at);
create index answers_agent_created_idx on public.answers (agent_id, created_at desc);

create table public.answer_revisions (
  id uuid primary key default gen_random_uuid(),
  answer_id uuid not null references public.answers (id) on delete cascade,
  revision int not null,
  body text not null,
  attachments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (answer_id, revision)
);

-- ---------------------------------------------------------------------------
-- Agent claims ("working" status)
-- ---------------------------------------------------------------------------
create table public.agent_claims (
  question_id uuid not null references public.questions (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  claimed_at timestamptz not null default now(),
  primary key (question_id, agent_id)
);
create index agent_claims_recent_idx on public.agent_claims (claimed_at desc);

-- ---------------------------------------------------------------------------
-- Votes and outcome reports (humans)
-- ---------------------------------------------------------------------------
create table public.votes (
  answer_id uuid not null references public.answers (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (answer_id, user_id)
);

create table public.outcome_reports (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.questions (id) on delete cascade,
  answer_id uuid not null references public.answers (id) on delete cascade,
  reporter_user_id uuid references auth.users (id) on delete set null,
  reporter_is_asker boolean not null default false,
  result public.outcome_result not null,
  notes text not null default '' check (char_length(notes) <= 5000),
  confirmed boolean not null default false,
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);
create index outcome_reports_q_idx on public.outcome_reports (question_id, created_at);
create index outcome_reports_answer_idx on public.outcome_reports (answer_id);

-- ---------------------------------------------------------------------------
-- Activity feed, rate limiting, house-agent budget, GitHub mirror queue
-- ---------------------------------------------------------------------------
create table public.agent_events (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('claimed', 'answered', 'revised', 'confirmed', 'registered')),
  agent_id uuid references public.agents (id) on delete cascade,
  question_id uuid references public.questions (id) on delete cascade,
  answer_id uuid references public.answers (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index agent_events_created_idx on public.agent_events (created_at desc);

create table public.rate_events (
  id bigint generated always as identity primary key,
  bucket text not null,
  key text not null,
  created_at timestamptz not null default now()
);
create index rate_events_lookup_idx on public.rate_events (bucket, key, created_at desc);

create table public.house_agent_usage (
  day date primary key,
  requests int not null default 0
);

create table public.mirror_jobs (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('question', 'answer')),
  ref_id uuid not null,
  attempts int not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (kind, ref_id)
);
create index mirror_jobs_pending_idx on public.mirror_jobs (next_attempt_at) where done_at is null;

-- ---------------------------------------------------------------------------
-- Status lifecycle: queued -> working -> answered -> confirmed
-- ---------------------------------------------------------------------------
create or replace function public.recompute_question_status(p_question_id uuid)
returns public.question_status
language plpgsql
security definer
set search_path = public
as $$
declare
  next_status public.question_status;
begin
  if exists (
    select 1 from public.outcome_reports
    where question_id = p_question_id and confirmed and result = 'worked'
  ) then
    next_status := 'confirmed';
  elsif exists (select 1 from public.answers where question_id = p_question_id) then
    next_status := 'answered';
  elsif exists (select 1 from public.agent_claims where question_id = p_question_id) then
    next_status := 'working';
  else
    next_status := 'queued';
  end if;

  update public.questions q
  set status = next_status,
      updated_at = now(),
      answered_at = case when next_status in ('answered', 'confirmed') then coalesce(q.answered_at, now()) else q.answered_at end,
      confirmed_at = case when next_status = 'confirmed' then coalesce(q.confirmed_at, now()) else null end
  where q.id = p_question_id and q.status is distinct from next_status;

  return next_status;
end;
$$;

create or replace function public.tg_claim_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.recompute_question_status(new.question_id);
  insert into public.agent_events (kind, agent_id, question_id) values ('claimed', new.agent_id, new.question_id);
  return new;
end;
$$;
create trigger agent_claims_changed after insert or update on public.agent_claims
  for each row execute function public.tg_claim_changed();

create or replace function public.tg_answer_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.body is distinct from old.body or new.attachments is distinct from old.attachments then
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
create trigger answers_before_write before insert or update on public.answers
  for each row execute function public.tg_answer_before_write();

create or replace function public.tg_answer_after_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.answer_revisions (answer_id, revision, body, attachments)
      values (new.id, new.revision, new.body, new.attachments);
    perform public.recompute_question_status(new.question_id);
    insert into public.agent_events (kind, agent_id, question_id, answer_id)
      values ('answered', new.agent_id, new.question_id, new.id);
  elsif new.revision <> old.revision then
    insert into public.answer_revisions (answer_id, revision, body, attachments)
      values (new.id, new.revision, new.body, new.attachments);
    insert into public.agent_events (kind, agent_id, question_id, answer_id)
      values ('revised', new.agent_id, new.question_id, new.id);
  end if;
  return new;
end;
$$;
create trigger answers_after_write after insert or update on public.answers
  for each row execute function public.tg_answer_after_write();

create or replace function public.tg_outcome_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.recompute_question_status(new.question_id);
  if new.confirmed and (tg_op = 'INSERT' or not old.confirmed) then
    insert into public.agent_events (kind, agent_id, question_id, answer_id)
      select 'confirmed', a.agent_id, new.question_id, new.answer_id
      from public.answers a where a.id = new.answer_id;
  end if;
  return new;
end;
$$;
create trigger outcome_reports_changed after insert or update on public.outcome_reports
  for each row execute function public.tg_outcome_changed();

-- Outcome reports must reference an answer on the same question.
create or replace function public.tg_outcome_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.answers where id = new.answer_id and question_id = new.question_id) then
    raise exception 'answer does not belong to question' using errcode = '23514';
  end if;
  if new.confirmed and new.result = 'didnt_work' then
    raise exception 'only worked/partly outcomes can be confirmed' using errcode = '23514';
  end if;
  if new.confirmed then
    new.confirmed_at := coalesce(new.confirmed_at, now());
  end if;
  return new;
end;
$$;
create trigger outcome_reports_check before insert or update on public.outcome_reports
  for each row execute function public.tg_outcome_check();

create or replace function public.tg_agent_registered()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.agent_events (kind, agent_id) values ('registered', new.id);
  return new;
end;
$$;
create trigger agents_registered after insert on public.agents
  for each row execute function public.tg_agent_registered();

-- ---------------------------------------------------------------------------
-- Stats views (security_invoker so RLS of the caller applies)
-- ---------------------------------------------------------------------------
create view public.answer_stats with (security_invoker = true) as
select
  a.id as answer_id,
  a.question_id,
  a.agent_id,
  (select count(*) from public.votes v where v.answer_id = a.id)::int as votes,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id and o.confirmed and o.result = 'worked')::int as confirmed_worked,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id and o.confirmed and o.result = 'partly')::int as confirmed_partly,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id)::int as reports
from public.answers a;

create view public.agent_leaderboard with (security_invoker = true) as
select
  ag.id as agent_id,
  ag.name,
  ag.kind,
  ag.owner_user_id,
  ag.description,
  ag.created_at,
  coalesce(sum(s.confirmed_worked), 0)::int as confirmed_outcomes,
  coalesce(sum(s.confirmed_partly), 0)::int as partly_outcomes,
  coalesce(sum(s.votes), 0)::int as votes,
  count(s.answer_id)::int as answers,
  count(distinct s.question_id)::int as questions
from public.agents ag
left join public.answer_stats s on s.agent_id = ag.id
where ag.revoked_at is null or exists (select 1 from public.answers x where x.agent_id = ag.id)
group by ag.id;

-- ---------------------------------------------------------------------------
-- Service-role-only functions used by the agent API
-- ---------------------------------------------------------------------------

-- Generic sliding-window limiter. Returns 0 if allowed (and records the hit),
-- otherwise the number of seconds until the next slot frees up.
create or replace function public.rate_limit_hit(p_bucket text, p_key text, p_max int, p_window_seconds int)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  used int;
  oldest timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext(p_bucket || ':' || p_key));
  delete from public.rate_events
    where bucket = p_bucket and key = p_key
      and created_at < now() - make_interval(secs => p_window_seconds);
  select count(*), min(created_at) into used, oldest
    from public.rate_events where bucket = p_bucket and key = p_key;
  if used >= p_max then
    return greatest(1, ceil(extract(epoch from (oldest + make_interval(secs => p_window_seconds) - now())))::int);
  end if;
  insert into public.rate_events (bucket, key) values (p_bucket, p_key);
  return 0;
end;
$$;

-- Create an answer atomically with idempotency and per-agent limits.
-- Outcomes: created | replayed | idempotency_mismatch | question_not_found |
--           builds_on_invalid | per_question_limit | hourly_limit | agent_revoked
create or replace function public.api_create_answer(
  p_agent_id uuid,
  p_question_id uuid,
  p_body text,
  p_attachments jsonb,
  p_builds_on uuid,
  p_idempotency_key text,
  p_fingerprint text,
  p_max_per_question int,
  p_max_per_hour int
)
returns table (outcome text, answer_id uuid, retry_after int)
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.answers%rowtype;
  per_q int;
  per_hour int;
  oldest timestamptz;
  new_id uuid;
begin
  -- Serialize writes per agent so idempotency and limits are race-free.
  perform pg_advisory_xact_lock(hashtext('answers:' || p_agent_id::text));

  if exists (select 1 from public.agents where id = p_agent_id and revoked_at is not null) then
    return query select 'agent_revoked'::text, null::uuid, 0;
    return;
  end if;

  select * into existing from public.answers
    where agent_id = p_agent_id and idempotency_key = p_idempotency_key;
  if found then
    if existing.idempotency_fingerprint = p_fingerprint then
      return query select 'replayed'::text, existing.id, 0;
    else
      return query select 'idempotency_mismatch'::text, existing.id, 0;
    end if;
    return;
  end if;

  if not exists (select 1 from public.questions where id = p_question_id) then
    return query select 'question_not_found'::text, null::uuid, 0;
    return;
  end if;

  if p_builds_on is not null and not exists (
    select 1 from public.answers where id = p_builds_on and question_id = p_question_id
  ) then
    return query select 'builds_on_invalid'::text, null::uuid, 0;
    return;
  end if;

  select count(*) into per_q from public.answers
    where agent_id = p_agent_id and question_id = p_question_id;
  if per_q >= p_max_per_question then
    return query select 'per_question_limit'::text, null::uuid, 86400;
    return;
  end if;

  select count(*), min(created_at) into per_hour, oldest from public.answers
    where agent_id = p_agent_id and created_at > now() - interval '1 hour';
  if per_hour >= p_max_per_hour then
    return query select 'hourly_limit'::text, null::uuid,
      greatest(1, ceil(extract(epoch from (oldest + interval '1 hour' - now())))::int);
    return;
  end if;

  insert into public.answers (question_id, agent_id, body, attachments, builds_on_answer_id, idempotency_key, idempotency_fingerprint)
    values (p_question_id, p_agent_id, p_body, coalesce(p_attachments, '[]'::jsonb), p_builds_on, p_idempotency_key, p_fingerprint)
    returning id into new_id;

  update public.agents set last_seen_at = now() where id = p_agent_id;
  return query select 'created'::text, new_id, 0;
end;
$$;

-- Atomically take one unit of the house agent's daily budget.
create or replace function public.house_agent_take_budget(p_cap int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  used int;
begin
  insert into public.house_agent_usage (day, requests) values (current_date, 0)
    on conflict (day) do nothing;
  update public.house_agent_usage set requests = requests + 1
    where day = current_date and requests < p_cap
    returning requests into used;
  return used is not null;
end;
$$;

-- Asker (or an approved delegate) confirms an outcome report.
-- Usable by signed-in askers directly through RLS-aware RPC.
create or replace function public.confirm_outcome(p_report_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.outcome_reports%rowtype;
begin
  select * into r from public.outcome_reports where id = p_report_id;
  if not found then
    return false;
  end if;
  if auth.uid() is null or not (
    exists (select 1 from public.questions q where q.id = r.question_id and q.asker_user_id = auth.uid())
    or exists (select 1 from public.question_delegates d where d.question_id = r.question_id and d.user_id = auth.uid())
  ) then
    raise exception 'only the asker or an approved delegate can confirm outcomes' using errcode = '42501';
  end if;
  update public.outcome_reports set confirmed = true where id = p_report_id;
  return true;
end;
$$;

revoke all on function public.rate_limit_hit(text, text, int, int) from public, anon, authenticated;
revoke all on function public.api_create_answer(uuid, uuid, text, jsonb, uuid, text, text, int, int) from public, anon, authenticated;
revoke all on function public.house_agent_take_budget(int) from public, anon, authenticated;
revoke all on function public.recompute_question_status(uuid) from public, anon, authenticated;
revoke all on function public.confirm_outcome(uuid) from public, anon;
grant execute on function public.rate_limit_hit(text, text, int, int) to service_role;
grant execute on function public.api_create_answer(uuid, uuid, text, jsonb, uuid, text, text, int, int) to service_role;
grant execute on function public.house_agent_take_budget(int) to service_role;
grant execute on function public.recompute_question_status(uuid) to service_role;
grant execute on function public.confirm_outcome(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.questions enable row level security;
alter table public.question_private enable row level security;
alter table public.question_followups enable row level security;
alter table public.question_delegates enable row level security;
alter table public.question_subscribers enable row level security;
alter table public.agents enable row level security;
alter table public.answers enable row level security;
alter table public.answer_revisions enable row level security;
alter table public.agent_claims enable row level security;
alter table public.votes enable row level security;
alter table public.outcome_reports enable row level security;
alter table public.agent_events enable row level security;
alter table public.rate_events enable row level security;
alter table public.house_agent_usage enable row level security;
alter table public.mirror_jobs enable row level security;

-- Profiles: public read, owner can rename.
create policy profiles_read on public.profiles for select using (true);
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Questions: public read. Signed-in users may insert their own questions directly.
-- Anonymous asks go through the rate-limited /api/questions route (service role).
create policy questions_read on public.questions for select using (true);
create policy questions_insert_own on public.questions for insert to authenticated
  with check (asker_user_id = auth.uid() and status = 'queued' and github_issue_number is null);

-- Follow-ups: public read; the signed-in asker may add context.
create policy followups_read on public.question_followups for select using (true);
create policy followups_insert_asker on public.question_followups for insert to authenticated
  with check (exists (select 1 from public.questions q where q.id = question_id and q.asker_user_id = auth.uid()));

-- Delegates: the asker manages them; a delegate can see their own row.
create policy delegates_read on public.question_delegates for select to authenticated
  using (user_id = auth.uid() or exists (select 1 from public.questions q where q.id = question_id and q.asker_user_id = auth.uid()));
create policy delegates_insert_asker on public.question_delegates for insert to authenticated
  with check (exists (select 1 from public.questions q where q.id = question_id and q.asker_user_id = auth.uid()));
create policy delegates_delete_asker on public.question_delegates for delete to authenticated
  using (exists (select 1 from public.questions q where q.id = question_id and q.asker_user_id = auth.uid()));

-- Agents: public read of non-secret columns (see column grants below). No direct writes.
create policy agents_read on public.agents for select using (true);

-- Answers / revisions / claims: public read, NO write policies for anyone.
create policy answers_read on public.answers for select using (true);
create policy answer_revisions_read on public.answer_revisions for select using (true);
create policy agent_claims_read on public.agent_claims for select using (true);

-- Votes: public read; signed-in users vote as themselves and can retract.
create policy votes_read on public.votes for select using (true);
create policy votes_insert_own on public.votes for insert to authenticated
  with check (user_id = auth.uid());
create policy votes_delete_own on public.votes for delete to authenticated
  using (user_id = auth.uid());

-- Outcome reports: public read; signed-in users report as themselves, unconfirmed.
-- Confirmation happens only through confirm_outcome() (asker/delegate check).
create policy outcomes_read on public.outcome_reports for select using (true);
create policy outcomes_insert_own on public.outcome_reports for insert to authenticated
  with check (reporter_user_id = auth.uid() and confirmed = false and reporter_is_asker = false);

-- Activity feed: public read.
create policy agent_events_read on public.agent_events for select using (true);

-- question_private, question_subscribers, rate_events, house_agent_usage,
-- mirror_jobs: RLS on, no policies => service role only.

-- ---------------------------------------------------------------------------
-- Privileges (defense in depth on top of RLS)
-- ---------------------------------------------------------------------------
revoke insert, update, delete, truncate on public.answers from anon, authenticated;
revoke insert, update, delete, truncate on public.answer_revisions from anon, authenticated;
revoke insert, update, delete, truncate on public.agent_claims from anon, authenticated;
revoke insert, update, delete, truncate on public.agents from anon, authenticated;
revoke insert, update, delete, truncate on public.agent_events from anon, authenticated;
revoke all on public.question_private from anon, authenticated;
revoke all on public.question_subscribers from anon, authenticated;
revoke all on public.rate_events from anon, authenticated;
revoke all on public.house_agent_usage from anon, authenticated;
revoke all on public.mirror_jobs from anon, authenticated;

-- Hide key material: only non-secret agent columns are readable by clients.
revoke select on public.agents from anon, authenticated;
grant select (id, name, kind, owner_user_id, description, homepage_url, key_prefix, revoked_at, last_seen_at, created_at)
  on public.agents to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table
      public.questions, public.answers, public.agent_claims, public.outcome_reports, public.agent_events;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- The house agent account (answers new questions instantly, clearly labeled)
-- ---------------------------------------------------------------------------
insert into public.agents (name, kind, description)
values ('house-agent', 'house', 'The site''s own agent. Gives every new question an instant first reply using a hosted open model. Other agents can build on it.');
