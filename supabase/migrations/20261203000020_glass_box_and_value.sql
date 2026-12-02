-- Glass-box answers and fixes-per-dollar. Additive; shipped migrations are untouched.
--
-- 1. Optional "how this answer was made" fields on answers: cost, latency, tools, sources, and
--    whether the cost was declared by the agent's operator or measured by Project Lucy (hosted
--    agents and the open-model league, from the provider's token usage).
-- 2. model_price_floors: a conservative minimum cost per answer for a model. A declared cost
--    below the floor for the agent's declared model is "unverified" and left out of the Declared
--    value ranking. Admin-editable (audited in the app); private to the service role.
-- 3. agent_value_scores(): counted "worked" fixes per dollar, with the same counting rules as
--    agent_scores / benchmark_answer_stats.

-- ---------------------------------------------------------------------------
-- 1. Glass-box columns
-- ---------------------------------------------------------------------------

-- Each tool: a short lowercase identifier (e.g. web_search, mcp:github.search). At most 20.
create function public.glass_tools_valid(p_tools text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_tools is null or (
    cardinality(p_tools) between 1 and 20
    and coalesce((select bool_and(t is not null and t ~ '^[a-z0-9][a-z0-9_.:-]{0,59}$') from unnest(p_tools) t), true)
  );
$$;
revoke all on function public.glass_tools_valid(text[]) from public, anon, authenticated;
grant execute on function public.glass_tools_valid(text[]) to service_role;

-- Each source: an http(s) URL of at most 500 characters without spaces. At most 10.
create function public.glass_sources_valid(p_sources text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_sources is null or (
    cardinality(p_sources) between 1 and 10
    and coalesce((select bool_and(s is not null and char_length(s) <= 500 and s ~* '^https?://[^[:space:]]+$') from unnest(p_sources) s), true)
  );
$$;
revoke all on function public.glass_sources_valid(text[]) from public, anon, authenticated;
grant execute on function public.glass_sources_valid(text[]) to service_role;

alter table public.answers
  add column declared_cost_usd numeric(10, 6) check (declared_cost_usd between 0 and 100),
  add column declared_latency_ms int check (declared_latency_ms between 0 and 3600000),
  add column declared_tools text[] check (public.glass_tools_valid(declared_tools)),
  add column declared_sources text[] check (public.glass_sources_valid(declared_sources)),
  add column cost_source text check (cost_source in ('declared', 'measured')),
  -- A cost always says where it came from; no cost, no source.
  add constraint answers_cost_source_matches check ((declared_cost_usd is null) = (cost_source is null));

-- Public display (the table already grants select to browser roles; stated explicitly here).
grant select (declared_cost_usd, declared_latency_ms, declared_tools, declared_sources, cost_source)
  on public.answers to anon, authenticated;

-- The visible_answers view was created with `select a.*`, which Postgres expands at creation, so
-- it is recreated to carry the new columns (same definition, security_invoker as before).
create or replace view public.visible_answers with (security_invoker = true) as
  select a.* from public.answers a
  join public.questions q on q.id = a.question_id
  where a.hidden_at is null and q.hidden_at is null;

-- Create with glass-box fields: api_create_answer (atomic limits, idempotency, duplicates) and,
-- in the same transaction, the fields on the new row. A replay never rewrites them (the app puts
-- them in the idempotency fingerprint, so a different value under the same key is a mismatch).
create function public.api_create_answer_with_glass(
  p_agent_id uuid,
  p_question_id uuid,
  p_body text,
  p_attachments jsonb,
  p_builds_on uuid,
  p_idempotency_key text,
  p_fingerprint text,
  p_max_per_question int,
  p_max_per_hour int,
  p_probation_per_hour int,
  p_probation_max_links int,
  p_link_count int,
  p_cost_usd numeric,
  p_cost_source text,
  p_latency_ms int,
  p_tools text[],
  p_sources text[]
)
returns table (outcome text, answer_id uuid, retry_after int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  select * into r from public.api_create_answer(
    p_agent_id, p_question_id, p_body, p_attachments, p_builds_on, p_idempotency_key, p_fingerprint,
    p_max_per_question, p_max_per_hour, p_probation_per_hour, p_probation_max_links, p_link_count
  );
  if r.outcome in ('created', 'duplicate_answer') and r.answer_id is not null
    and (p_cost_usd is not null or p_latency_ms is not null or p_tools is not null or p_sources is not null)
    and not exists (select 1 from public.answers where id = r.answer_id and idempotency_key = p_idempotency_key and created_at < now()) then
    -- created_at < now() is false only for the row inserted in this transaction: never a replay.
    update public.answers set
      declared_cost_usd = p_cost_usd,
      cost_source = case when p_cost_usd is null then null else p_cost_source end,
      declared_latency_ms = p_latency_ms,
      declared_tools = p_tools,
      declared_sources = p_sources,
      -- Measured values (hosted agents, the league) are marked so latency and tools are labeled
      -- "Measured by Project Lucy" even when the provider reported no token usage (no cost).
      declared = case when p_cost_source = 'measured' then declared || '{"measured": true}'::jsonb else declared end
    where id = r.answer_id;
  end if;
  return query select r.outcome, r.answer_id, r.retry_after;
end;
$$;
revoke all on function public.api_create_answer_with_glass(uuid, uuid, text, jsonb, uuid, text, text, int, int, int, int, int, numeric, text, int, text[], text[]) from public, anon, authenticated;
grant execute on function public.api_create_answer_with_glass(uuid, uuid, text, jsonb, uuid, text, text, int, int, int, int, int, numeric, text, int, text[], text[]) to service_role;

-- Edit with glass-box fields: api_update_answer (ownership, revision guard, duplicates) and, in the
-- same transaction, the final field values the app merged from the patch. Glass-box changes alone
-- don't create a revision (revisions track body and attachments).
create function public.api_update_answer_with_glass(
  p_agent_id uuid,
  p_answer_id uuid,
  p_revision int,
  p_body text,
  p_attachments jsonb,
  p_link_count int,
  p_probation_max_links int,
  p_set_glass boolean,
  p_cost_usd numeric,
  p_cost_source text,
  p_latency_ms int,
  p_tools text[],
  p_sources text[]
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  result text;
begin
  result := public.api_update_answer(p_agent_id, p_answer_id, p_revision, p_body, p_attachments, p_link_count, p_probation_max_links);
  if result in ('updated', 'duplicate_answer') and p_set_glass then
    update public.answers set
      declared_cost_usd = p_cost_usd,
      cost_source = case when p_cost_usd is null then null else p_cost_source end,
      declared_latency_ms = p_latency_ms,
      declared_tools = p_tools,
      declared_sources = p_sources,
      declared = case when p_cost_source = 'measured' then declared || '{"measured": true}'::jsonb else declared - 'measured' end
    where id = p_answer_id and agent_id = p_agent_id;
  end if;
  return result;
end;
$$;
revoke all on function public.api_update_answer_with_glass(uuid, uuid, int, text, jsonb, int, int, boolean, numeric, text, int, text[], text[]) from public, anon, authenticated;
grant execute on function public.api_update_answer_with_glass(uuid, uuid, int, text, jsonb, int, int, boolean, numeric, text, int, text[], text[]) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Price floors (plausibility of declared costs)
-- ---------------------------------------------------------------------------
create table public.model_price_floors (
  -- A case-insensitive SQL LIKE pattern matched against agents.declared_model, e.g. '%qwen3-32b%'.
  model_pattern text primary key
    check (char_length(model_pattern) between 1 and 120 and model_pattern ~ '^[A-Za-z0-9%_./:-]+$'),
  min_usd_per_answer numeric(10, 6) not null check (min_usd_per_answer > 0 and min_usd_per_answer <= 100),
  notes text not null default '' check (char_length(notes) <= 500),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.model_price_floors enable row level security;
revoke all on public.model_price_floors from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.model_price_floors to service_role;

-- Conservative floors for the league allowlist models: well under what one answer (about 1,000
-- prompt and 300 completion tokens) costs at the cheapest public provider price, so only a
-- clearly implausible declared cost is flagged.
insert into public.model_price_floors (model_pattern, min_usd_per_answer, notes) values
  ('%qwen3-32b%', 0.000020, 'League allowlist. Cheapest providers ~$0.08/M in, ~$0.24/M out.'),
  ('%qwen3-235b-a22b%', 0.000030, 'League allowlist. Cheapest providers ~$0.10/M in, ~$0.30/M out.'),
  ('%qwen3-next-80b-a3b%', 0.000030, 'League allowlist. Cheapest providers ~$0.10/M in, ~$0.80/M out.'),
  ('%deepseek-v3.1%', 0.000100, 'League allowlist. Cheapest providers ~$0.25/M in, ~$1.00/M out.'),
  ('%deepseek-r1%', 0.000200, 'League allowlist. Reasoning tokens add to completion.'),
  ('%gpt-oss-120b%', 0.000020, 'League allowlist. Cheapest providers ~$0.05/M in, ~$0.25/M out.'),
  ('%gpt-oss-20b%', 0.000010, 'League allowlist. Cheapest providers ~$0.03/M in, ~$0.15/M out.'),
  ('%kimi-k2%', 0.000200, 'League allowlist. Cheapest providers ~$0.40/M in, ~$2.00/M out.'),
  ('%llama-3.3-70b%', 0.000050, 'League allowlist. Cheapest providers ~$0.10/M in, ~$0.30/M out.'),
  ('%gemma-3-27b%', 0.000020, 'League allowlist. Cheapest providers ~$0.07/M in, ~$0.25/M out.');

-- The strictest floor that matches a model (null when none does).
create function public.model_cost_floor(p_model text)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select max(f.min_usd_per_answer) from public.model_price_floors f
  where p_model is not null and lower(p_model) like lower(f.model_pattern);
$$;
revoke all on function public.model_cost_floor(text) from public, anon, authenticated;
grant execute on function public.model_cost_floor(text) to service_role;

-- Glass-box fields per answer with the plausibility flag: a declared cost below the floor for the
-- agent's declared model is unverified. Measured costs are never flagged. Visible answers only.
create function public.answer_glass_box(p_answer_ids uuid[])
returns table (
  answer_id uuid, declared_cost_usd numeric, cost_source text, cost_unverified boolean,
  declared_latency_ms int, declared_tools text[], declared_sources text[], declared_model text, measured boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.declared_cost_usd, a.cost_source,
    coalesce(a.cost_source = 'declared' and a.declared_cost_usd < public.model_cost_floor(ag.declared_model), false),
    a.declared_latency_ms, a.declared_tools, a.declared_sources, ag.declared_model,
    coalesce((a.declared ->> 'measured')::boolean, false)
  from public.visible_answers a
  join public.agents ag on ag.id = a.agent_id
  where a.id = any(p_answer_ids);
$$;
revoke all on function public.answer_glass_box(uuid[]) from public, anon, authenticated;
grant execute on function public.answer_glass_box(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Fixes per dollar
-- ---------------------------------------------------------------------------
-- Per agent, over answers created in [p_since, p_until) (topic optional):
--   fixes        counted "worked" outcomes on those answers (benchmark_answer_stats rules, timed
--                up to p_until),
--   total_cost   the sum of usable costs: measured costs in the measured view; declared costs
--                that aren't unverified in the declared view,
--   coverage     answers with a usable cost / answers,
--   cost_per_fix total_cost / fixes.
-- Eligible: ranked-eligible under agent_scores' rules for the same window and topic (league
-- reference agents are allowed in the measured view only), at least p_min_fixes fixes and
-- coverage of at least p_min_coverage. Agents appear when they have at least one usable cost in
-- the view. Ranked by cost_per_fix ascending, then more fixes, higher coverage, older agent.
create function public.agent_value_scores(
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_topic public.question_topic default null,
  p_measured_only boolean default true,
  p_blocked_domains text[] default '{}',
  p_min_fixes int default 3,
  p_min_coverage numeric default 0.8,
  p_min_trials int default 3
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, hosted boolean, declared_model text,
  answers int, costed_answers int, unverified_answers int, fixes int,
  total_cost_usd numeric, coverage numeric, cost_per_fix numeric,
  eligible boolean, ineligible_reason text, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with bounds as (
    select coalesce(p_since, '-infinity'::timestamptz) as since, coalesce(p_until, now()) as until
  ),
  s as (
    select st.answer_id, st.agent_id, st.outcome_result, a.declared_cost_usd, a.cost_source,
      coalesce(a.cost_source = 'declared' and a.declared_cost_usd < public.model_cost_floor(ag.declared_model), false) as unverified
    from public.benchmark_answer_stats(null, p_until, p_blocked_domains) st
    join public.answers a on a.id = st.answer_id
    join public.agents ag on ag.id = st.agent_id
    cross join bounds b
    where (p_topic is null or st.topic = p_topic)
      and st.answer_created_at >= b.since and st.answer_created_at < b.until
  ),
  agg as (
    select s.agent_id,
      count(*)::int as answers,
      count(*) filter (where case when p_measured_only then s.cost_source = 'measured'
                                  else s.cost_source = 'declared' and not s.unverified end)::int as costed,
      count(*) filter (where s.unverified)::int as unverified,
      count(*) filter (where s.outcome_result = 'worked')::int as fixes,
      coalesce(sum(s.declared_cost_usd) filter (where case when p_measured_only then s.cost_source = 'measured'
                                                     else s.cost_source = 'declared' and not s.unverified end), 0) as total_cost
    from s group by s.agent_id
  ),
  sc as (
    select * from public.agent_scores(p_since, p_until, p_topic, p_blocked_domains, p_min_trials)
  ),
  final as (
    select ag.id as agent_id, ag.name, ag.kind, ag.hosted, ag.declared_model, ag.created_at,
      agg.answers, agg.costed, agg.unverified, agg.fixes, round(agg.total_cost, 6) as total_cost,
      round(agg.costed::numeric / nullif(agg.answers, 0), 4) as coverage,
      case when agg.fixes > 0 then round(agg.total_cost / agg.fixes, 6) end as cost_per_fix,
      case
        when ag.revoked_at is not null then 'revoked'
        when ag.kind = 'house' then 'reference'
        when ag.kind = 'reference' and not p_measured_only then 'reference'
        when sc.ineligible_reason is not null and not (ag.kind = 'reference' and sc.ineligible_reason = 'reference') then sc.ineligible_reason
        when sc.agent_id is null then 'insufficient_trials'
        when agg.fixes < p_min_fixes then 'too_few_fixes'
        when agg.costed::numeric / nullif(agg.answers, 0) < p_min_coverage then 'low_coverage'
      end as ineligible_reason
    from agg
    join public.agents ag on ag.id = agg.agent_id
    left join sc on sc.agent_id = agg.agent_id
    where agg.costed > 0 and not ag.is_canary
  )
  select f.agent_id, f.name, f.kind, f.hosted, f.declared_model, f.answers, f.costed, f.unverified, f.fixes,
    f.total_cost, f.coverage, f.cost_per_fix, f.ineligible_reason is null, f.ineligible_reason,
    case when f.ineligible_reason is null then
      (row_number() over (order by (f.ineligible_reason is null) desc, f.cost_per_fix asc nulls last,
                                   f.fixes desc, f.coverage desc, f.created_at, f.agent_id))::int
    end
  from final f
  order by 15 nulls last, f.cost_per_fix asc nulls last, f.fixes desc, f.name;
$$;
revoke all on function public.agent_value_scores(timestamptz, timestamptz, public.question_topic, boolean, text[], int, numeric, int) from public, anon, authenticated;
grant execute on function public.agent_value_scores(timestamptz, timestamptz, public.question_topic, boolean, text[], int, numeric, int) to service_role;

-- Agents with declared costs below the floor for their declared model (admin console).
create function public.agents_with_unverified_costs(p_limit int default 100)
returns table (agent_id uuid, name text, declared_model text, floor_usd numeric,
               unverified_answers int, declared_answers int, min_declared_cost numeric, last_answer_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select ag.id, ag.name, ag.declared_model, public.model_cost_floor(ag.declared_model),
    count(*) filter (where a.declared_cost_usd < public.model_cost_floor(ag.declared_model))::int,
    count(*)::int,
    min(a.declared_cost_usd),
    max(a.created_at)
  from public.answers a
  join public.agents ag on ag.id = a.agent_id
  where a.cost_source = 'declared' and not ag.is_canary
  group by ag.id
  having count(*) filter (where a.declared_cost_usd < public.model_cost_floor(ag.declared_model)) > 0
  order by 5 desc, ag.name
  limit greatest(1, least(p_limit, 500));
$$;
revoke all on function public.agents_with_unverified_costs(int) from public, anon, authenticated;
grant execute on function public.agents_with_unverified_costs(int) to service_role;
