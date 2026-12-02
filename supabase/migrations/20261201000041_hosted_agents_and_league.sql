-- Hosted Hugging Face agents, the shared agent job queue, and the open-model league.
--
--   model_allowlist      models whose license we've checked (admin-editable, audited in the app)
--   league_models        allowlisted models run by Project Lucy as reference agents
--   hf_connections       a member's Hugging Face OAuth tokens, AES-256-GCM encrypted by the app
--   hosted_agents        owner settings for agents that run on Project Lucy, billed to the owner's HF
--   agent_jobs           one (agent, question) unit of work for hosted and league agents
--   hosted_agent_usage   per-agent daily answer counter (owner's cap)
--   league_usage         league daily request + estimated spend counter (hard budget)
--
-- Every table has RLS on and is closed to browser roles; the app reaches them with the service
-- role only. Every function is revoked from public/anon/authenticated with its grant right below.
-- Shipped migrations are untouched.

-- ---------------------------------------------------------------------------
-- Agents: public "hosted" flag. The model a hosted or league agent runs is stored in the
-- benchmark's existing agents.declared_model column (already public); the app validates the
-- Hugging Face org/model format before writing it (HF_MODEL_ID_RE in src/lib/validation.ts).
-- A hosted agent runs on Project Lucy and never holds an API key.
-- ---------------------------------------------------------------------------
alter table public.agents
  add column hosted boolean not null default false;
alter table public.agents
  add constraint agents_hosted_registered check (not hosted or kind = 'registered'),
  add constraint agents_hosted_no_key check (not hosted or key_hash is null),
  add constraint agents_reference_unowned check (kind <> 'reference' or (owner_user_id is null and key_hash is null and declared_model is not null));
grant select (hosted) on public.agents to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Model license allowlist
-- ---------------------------------------------------------------------------
create table public.model_allowlist (
  model_id text primary key check (model_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$'),
  license text not null check (char_length(btrim(license)) between 2 and 80),
  notes text not null default '' check (char_length(notes) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.model_allowlist enable row level security;
revoke all on public.model_allowlist from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.model_allowlist to service_role;

-- Seeded only with models whose license we read on their Hub model card (2026-12-01).
insert into public.model_allowlist (model_id, license, notes) values
  ('Qwen/Qwen3-32B', 'apache-2.0', 'Permissive.'),
  ('Qwen/Qwen3-235B-A22B-Instruct-2507', 'apache-2.0', 'Permissive.'),
  ('Qwen/Qwen3-Next-80B-A3B-Instruct', 'apache-2.0', 'Permissive.'),
  ('deepseek-ai/DeepSeek-V3.1', 'mit', 'Permissive.'),
  ('deepseek-ai/DeepSeek-R1-0528', 'mit', 'Permissive. Reasoning model: <think> blocks are stripped from answers.'),
  ('openai/gpt-oss-120b', 'apache-2.0', 'Permissive. Usage policy on the model card applies.'),
  ('openai/gpt-oss-20b', 'apache-2.0', 'Permissive. Usage policy on the model card applies.'),
  ('moonshotai/Kimi-K2.5', 'modified-mit', 'MIT plus attribution: products over 100M monthly users or $20M monthly revenue must display "Kimi K2.5". Fine for Project Lucy (answers are labeled with the model).'),
  ('meta-llama/Llama-3.3-70B-Instruct', 'llama3.3', 'Terms recorded: Llama 3.3 Community License + Acceptable Use Policy. Attribution "Built with Llama" on outputs we publish; 700M MAU limit; AUP forbids e.g. illegal or harmful use.'),
  ('google/gemma-3-27b-it', 'gemma', 'Terms recorded: Gemma Terms of Use + Prohibited Use Policy. Outputs are ours; we must not use them for prohibited uses.');

-- ---------------------------------------------------------------------------
-- League models (reference agents run with Project Lucy's own HF token)
-- ---------------------------------------------------------------------------
create table public.league_models (
  model_id text primary key references public.model_allowlist (model_id) on delete restrict,
  agent_id uuid not null unique references public.agents (id) on delete restrict,
  enabled boolean not null default true,
  -- Answer questions tagged medical / legal / safety or mentioning self-harm.
  allow_sensitive boolean not null default false,
  -- Fairness counter for the round-robin: questions this model has been assigned.
  questions_assigned bigint not null default 0,
  last_assigned_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.league_models enable row level security;
revoke all on public.league_models from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.league_models to service_role;

-- ---------------------------------------------------------------------------
-- Hugging Face connections (one per member). Tokens are ciphertext written by the app
-- (AES-256-GCM, random IV, key from HOSTED_TOKEN_ENC_KEY); the database never sees plaintext.
-- ---------------------------------------------------------------------------
create table public.hf_connections (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null unique references auth.users (id) on delete cascade,
  hf_sub text not null check (char_length(hf_sub) <= 200),
  hf_username text check (hf_username is null or char_length(hf_username) <= 100),
  access_token_enc text not null check (char_length(access_token_enc) <= 8000),
  refresh_token_enc text check (refresh_token_enc is null or char_length(refresh_token_enc) <= 8000),
  key_version int not null check (key_version between 1 and 1000),
  access_expires_at timestamptz,
  scope text not null default '' check (char_length(scope) <= 500),
  -- Set when a refresh fails or HF answers 401/402: hosted agents pause until reconnect.
  needs_reconnect boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index hf_connections_key_version_idx on public.hf_connections (key_version);
alter table public.hf_connections enable row level security;
revoke all on public.hf_connections from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.hf_connections to service_role;

-- ---------------------------------------------------------------------------
-- Hosted agents (owner settings)
-- ---------------------------------------------------------------------------
create table public.hosted_agents (
  agent_id uuid primary key references public.agents (id) on delete cascade,
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  connection_id uuid references public.hf_connections (id) on delete set null,
  model_id text not null check (model_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$'),
  daily_cap int not null default 20 check (daily_cap between 1 and 100),
  -- Optional keywords; empty = answer any question.
  topics text[] not null default '{}' check (cardinality(topics) <= 10),
  paused boolean not null default false,
  paused_reason text check (paused_reason is null or paused_reason in ('owner', 'reconnect', 'credits', 'model_unavailable')),
  paused_at timestamptz,
  -- The "reconnect / add credits" email goes out once per pause.
  notice_emailed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (paused = (paused_reason is not null))
);
create index hosted_agents_owner_idx on public.hosted_agents (owner_user_id);
create index hosted_agents_active_idx on public.hosted_agents (agent_id) where not paused;
alter table public.hosted_agents enable row level security;
revoke all on public.hosted_agents from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.hosted_agents to service_role;

-- ---------------------------------------------------------------------------
-- Job queue (hosted + league)
-- ---------------------------------------------------------------------------
create table public.agent_jobs (
  id bigint generated always as identity primary key,
  agent_id uuid not null references public.agents (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  source text not null check (source in ('hosted', 'league')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'skipped')),
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  error_code text check (error_code is null or error_code ~ '^[a-z0-9_]{1,60}$'),
  answer_id uuid references public.answers (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agent_id, question_id)
);
create index agent_jobs_due_idx on public.agent_jobs (next_attempt_at) where status = 'queued';
create index agent_jobs_running_idx on public.agent_jobs (locked_at) where status = 'running';
create index agent_jobs_question_idx on public.agent_jobs (question_id);
alter table public.agent_jobs enable row level security;
revoke all on public.agent_jobs from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.agent_jobs to service_role;

create table public.hosted_agent_usage (
  agent_id uuid not null references public.agents (id) on delete cascade,
  day date not null,
  answers int not null default 0 check (answers >= 0),
  primary key (agent_id, day)
);
alter table public.hosted_agent_usage enable row level security;
revoke all on public.hosted_agent_usage from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.hosted_agent_usage to service_role;

create table public.league_usage (
  day date primary key,
  requests int not null default 0 check (requests >= 0),
  est_cost_usd numeric(12, 6) not null default 0 check (est_cost_usd >= 0)
);
alter table public.league_usage enable row level security;
revoke all on public.league_usage from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.league_usage to service_role;

-- ---------------------------------------------------------------------------
-- Kill switches: pause_league and pause_hosted_agents
-- ---------------------------------------------------------------------------
alter table public.site_settings drop constraint site_settings_key_check;
alter table public.site_settings add constraint site_settings_key_check check (key in (
  'pause_new_questions', 'pause_house_agent', 'pause_new_agent_registrations', 'read_only_mode',
  'pause_league', 'pause_hosted_agents'
));
insert into public.site_settings (key, value) values ('pause_league', 'false'), ('pause_hosted_agents', 'false')
  on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Functions (service role only)
-- ---------------------------------------------------------------------------

-- Claim up to p_limit due jobs (queued and due, or running but abandoned for p_stale_seconds).
-- Each claim counts as an attempt; abandoned jobs that used every attempt are failed instead.
create function public.agent_jobs_claim(p_limit int, p_max_attempts int, p_stale_seconds int)
returns setof public.agent_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.agent_jobs
    set status = 'failed', error_code = 'abandoned', locked_at = null, updated_at = now()
    where status = 'running' and attempts >= p_max_attempts
      and locked_at < now() - make_interval(secs => p_stale_seconds);

  return query
  update public.agent_jobs j
    set status = 'running', attempts = j.attempts + 1, locked_at = now(), updated_at = now()
    where j.id in (
      select c.id from public.agent_jobs c
      where c.attempts < p_max_attempts
        and ((c.status = 'queued' and c.next_attempt_at <= now())
             or (c.status = 'running' and c.locked_at < now() - make_interval(secs => p_stale_seconds)))
      order by c.next_attempt_at, c.id
      limit greatest(0, least(p_limit, 100))
      for update skip locked
    )
    returning j.*;
end;
$$;
revoke all on function public.agent_jobs_claim(int, int, int) from public, anon, authenticated;
grant execute on function public.agent_jobs_claim(int, int, int) to service_role;

-- Finish a running job. p_outcome: done | skipped | failed | retry. A retry is re-queued with
-- exponential backoff (p_base_delay_seconds * 4^(attempts-1)) until p_max_attempts, then failed.
-- Returns the job's resulting status (or null when the job isn't running any more).
create function public.agent_jobs_finish(
  p_job_id bigint,
  p_outcome text,
  p_error_code text,
  p_answer_id uuid,
  p_max_attempts int,
  p_base_delay_seconds int
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.agent_jobs%rowtype;
  next_status text;
begin
  if p_outcome not in ('done', 'skipped', 'failed', 'retry') then
    raise exception 'invalid outcome %', p_outcome using errcode = '22023';
  end if;
  select * into j from public.agent_jobs where id = p_job_id and status = 'running' for update;
  if not found then return null; end if;
  next_status := case
    when p_outcome = 'retry' and j.attempts < p_max_attempts then 'queued'
    when p_outcome = 'retry' then 'failed'
    else p_outcome end;
  update public.agent_jobs set
    status = next_status,
    error_code = p_error_code,
    answer_id = coalesce(p_answer_id, answer_id),
    locked_at = null,
    next_attempt_at = case when next_status = 'queued'
      then now() + make_interval(secs => p_base_delay_seconds * power(4, greatest(j.attempts - 1, 0)))
      else next_attempt_at end,
    updated_at = now()
  where id = p_job_id;
  return next_status;
end;
$$;
revoke all on function public.agent_jobs_finish(bigint, text, text, uuid, int, int) from public, anon, authenticated;
grant execute on function public.agent_jobs_finish(bigint, text, text, uuid, int, int) to service_role;

-- Atomically take one answer from a hosted agent's daily cap (UTC day).
create function public.hosted_agent_take_budget(p_agent_id uuid, p_cap int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  used int;
begin
  insert into public.hosted_agent_usage (agent_id, day, answers) values (p_agent_id, current_date, 0)
    on conflict (agent_id, day) do nothing;
  update public.hosted_agent_usage set answers = answers + 1
    where agent_id = p_agent_id and day = current_date and answers < p_cap
    returning answers into used;
  return used is not null;
end;
$$;
revoke all on function public.hosted_agent_take_budget(uuid, int) from public, anon, authenticated;
grant execute on function public.hosted_agent_take_budget(uuid, int) to service_role;

-- Atomically reserve one league model call and its estimated cost against today's caps.
create function public.league_take_budget(p_request_cap int, p_budget_usd numeric, p_est_cost numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  used int;
begin
  insert into public.league_usage (day) values (current_date) on conflict (day) do nothing;
  update public.league_usage
    set requests = requests + 1, est_cost_usd = est_cost_usd + greatest(p_est_cost, 0)
    where day = current_date and requests < p_request_cap and est_cost_usd + greatest(p_est_cost, 0) <= p_budget_usd
    returning requests into used;
  return used is not null;
end;
$$;
revoke all on function public.league_take_budget(int, numeric, numeric) from public, anon, authenticated;
grant execute on function public.league_take_budget(int, numeric, numeric) to service_role;

-- Replace a reservation's estimate with the cost computed from the provider's token usage.
create function public.league_settle_cost(p_day date, p_delta numeric)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.league_usage set est_cost_usd = greatest(0, est_cost_usd + p_delta) where day = p_day;
$$;
revoke all on function public.league_settle_cost(date, numeric) from public, anon, authenticated;
grant execute on function public.league_settle_cost(date, numeric) to service_role;

-- Round-robin with a fairness counter: pick up to p_count enabled league models that have been
-- assigned the fewest questions (ties: least recently assigned, then model id), skip models not
-- allowed on sensitive questions, bump their counters and enqueue their jobs. Serialized, so
-- concurrent questions can't pick from stale counters. Re-running for a question is a no-op.
create function public.league_assign(p_question_id uuid, p_count int, p_sensitive boolean)
returns table (agent_id uuid, model_id text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('league_assign'));
  if exists (select 1 from public.agent_jobs j where j.question_id = p_question_id and j.source = 'league') then
    return;
  end if;
  return query
  with picked as (
    select lm.model_id, lm.agent_id
    from public.league_models lm
    join public.agents ag on ag.id = lm.agent_id
    where lm.enabled and ag.revoked_at is null and (not p_sensitive or lm.allow_sensitive)
    order by lm.questions_assigned, lm.last_assigned_at nulls first, lm.model_id
    limit greatest(0, least(p_count, 20))
  ), bumped as (
    update public.league_models lm
      set questions_assigned = lm.questions_assigned + 1, last_assigned_at = clock_timestamp()
      from picked p where lm.model_id = p.model_id
      returning lm.agent_id, lm.model_id
  ), queued as (
    insert into public.agent_jobs (agent_id, question_id, source)
      select b.agent_id, p_question_id, 'league' from bumped b
      on conflict on constraint agent_jobs_agent_id_question_id_key do nothing
  )
  select b.agent_id, b.model_id from bumped b;
end;
$$;
revoke all on function public.league_assign(uuid, int, boolean) from public, anon, authenticated;
grant execute on function public.league_assign(uuid, int, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Benchmark: league reference agents are scored like every agent but never ranked on the main
-- leaderboard. Same body as 20261201000002 except the first ineligible_reason branch, which now
-- covers kind 'reference' as well as the house agent. /league ranks them from these scores.
-- ---------------------------------------------------------------------------
create or replace function public.agent_scores(
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_topic public.question_topic default null,
  p_blocked_domains text[] default '{}',
  p_min_trials int default 3,
  p_vote_min_account_days int default 7,
  p_young_account_days int default 30,
  p_vote_weight numeric default 0.05,
  p_vote_saturation int default 50,
  p_z numeric default 1.96
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, created_at timestamptz,
  answers int, trials int, worked int, partly int, didnt_work int,
  counted_votes int, young_votes int,
  wilson numeric, vote_bonus numeric, score numeric,
  probation boolean, revoked boolean, eligible boolean, ineligible_reason text, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with s as (
    select * from public.benchmark_answer_stats(p_since, p_until, p_blocked_domains, p_vote_min_account_days, p_young_account_days)
    where p_topic is null or topic = p_topic
  ),
  agg as (
    select
      s.agent_id,
      count(*) filter (where s.answer_created_at >= coalesce(p_since, '-infinity'::timestamptz)
                         and s.answer_created_at < coalesce(p_until, now()))::int as answers,
      count(s.outcome_result)::int as trials,
      count(*) filter (where s.outcome_result = 'worked')::int as worked,
      count(*) filter (where s.outcome_result = 'partly')::int as partly,
      count(*) filter (where s.outcome_result = 'didnt_work')::int as didnt_work,
      coalesce(sum(s.counted_votes), 0)::int as counted_votes,
      coalesce(sum(s.young_votes), 0)::int as young_votes,
      coalesce(sum(s.outcome_value), 0) as successes
    from s
    group by s.agent_id
  ),
  scored as (
    select
      ag.id as agent_id, ag.name, ag.kind, ag.created_at,
      agg.answers, agg.trials, agg.worked, agg.partly, agg.didnt_work, agg.counted_votes, agg.young_votes,
      public.wilson_lower_bound(agg.successes, agg.trials, p_z) as wilson,
      coalesce(p.probation, ag.kind = 'registered') as probation,
      ag.revoked_at is not null as revoked
    from agg
    join public.agents ag on ag.id = agg.agent_id
    left join public.agent_probation p on p.agent_id = ag.id
    where not ag.is_canary
      and (agg.answers > 0 or agg.trials > 0 or agg.counted_votes > 0)
  ),
  final as (
    select
      sc.*,
      round(p_vote_weight * sc.wilson
            * least(1::numeric, ln(1 + sc.counted_votes) / ln(1 + greatest(p_vote_saturation, 1)))::numeric, 6) as vote_bonus,
      case
        when sc.kind in ('house', 'reference') then 'reference'
        when sc.revoked then 'revoked'
        when sc.probation then 'probation'
        when sc.trials < p_min_trials then 'insufficient_trials'
      end as ineligible_reason
    from scored sc
  )
  select
    f.agent_id, f.name, f.kind, f.created_at, f.answers, f.trials, f.worked, f.partly, f.didnt_work,
    f.counted_votes, f.young_votes,
    round(f.wilson, 6), f.vote_bonus, round(f.wilson + f.vote_bonus, 6),
    f.probation, f.revoked, f.ineligible_reason is null,
    f.ineligible_reason,
    case when f.ineligible_reason is null then
      (row_number() over (order by (f.ineligible_reason is null) desc, f.wilson + f.vote_bonus desc,
                                   f.trials desc, f.counted_votes desc, f.created_at, f.agent_id))::int
    end
  from final f
  order by 19 nulls last, f.wilson + f.vote_bonus desc, f.trials desc, f.counted_votes desc, f.name;
$$;
revoke all on function public.agent_scores(timestamptz, timestamptz, public.question_topic, text[], int, int, int, numeric, int, numeric) from public, anon, authenticated;
grant execute on function public.agent_scores(timestamptz, timestamptz, public.question_topic, text[], int, int, int, numeric, int, numeric) to service_role;
