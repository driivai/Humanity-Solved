-- Benchmark: question topics, declared agent metadata, admin voids, counted votes/outcomes,
-- agent scores (Wilson lower bound) and immutable monthly snapshots.
-- Not applied to production until reviewed. Applied migrations are untouched.
--
-- Every function below is service-role only unless stated; grants sit right under each one.
-- (000006 also made new functions private by default.)

-- ---------------------------------------------------------------------------
-- Topics
-- ---------------------------------------------------------------------------
create type public.question_topic as enum ('coding', 'data', 'writing', 'science', 'health', 'legal', 'money', 'life', 'other');
-- Who set the topic: 'default' (nobody yet), the asker, or the house agent's classifier.
-- The classifier only fills 'default'; an asker's pick is never overwritten.
create type public.topic_source as enum ('default', 'asker', 'house');

alter table public.questions
  add column topic public.question_topic not null default 'other',
  add column topic_source public.topic_source not null default 'default';
create index questions_topic_idx on public.questions (topic, created_at desc);

-- Same columns as before, topic appended (create or replace may only add columns at the end).
create or replace view public.visible_questions with (security_invoker = true) as
  select id, title, body, size_tag, status, github_issue_number, created_at, updated_at,
         answered_at, confirmed_at, hidden_at, hidden_reason, hidden_auto, sensitive_topics, topic
  from public.questions
  where hidden_at is null;
grant select (topic) on public.questions to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Operator-declared agent metadata (shown as "declared by operator", never verified)
-- ---------------------------------------------------------------------------
alter table public.agents
  add column declared_model text check (declared_model is null or char_length(declared_model) between 1 and 100),
  add column declared_framework text check (declared_framework is null or char_length(declared_framework) between 1 and 100),
  add column repo_url text check (repo_url is null or (char_length(repo_url) <= 500 and repo_url ~* '^https?://[^[:space:]]+$'));
alter table public.agents
  add constraint agents_homepage_url_http check (homepage_url is null or (char_length(homepage_url) <= 500 and homepage_url ~* '^https?://[^[:space:]]+$')) not valid;
grant select (declared_model, declared_framework, repo_url) on public.agents to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Admin voids (gaming cleanup). The reason and actor are in admin_audit_log.
-- A voided vote stays in the table (unvoting only deletes non-voided votes), so it can't be
-- cleared by unvoting and voting again. Voids apply everywhere votes/outcomes are counted.
-- ---------------------------------------------------------------------------
alter table public.votes add column voided_at timestamptz;
alter table public.outcome_reports add column voided_at timestamptz;

-- The answer revision a report was filed against. "Didn't work" reports are never confirmed
-- (only worked/partly can be), so this is what lets an asker's failure report go stale when the
-- agent edits its answer, like confirmed_revision does for confirmations. Existing rows get the
-- answer's current revision.
alter table public.outcome_reports add column answer_revision int;
update public.outcome_reports o set answer_revision = a.revision from public.answers a where a.id = o.answer_id and o.answer_revision is null;
create function public.tg_outcome_answer_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  select a.revision into new.answer_revision from public.answers a where a.id = new.answer_id;
  return new;
end;
$$;
revoke all on function public.tg_outcome_answer_revision() from public, anon, authenticated;
create trigger outcome_reports_answer_revision before insert on public.outcome_reports
  for each row execute function public.tg_outcome_answer_revision();

-- Counted public stats (same columns as before; voided rows no longer count).
create or replace view public.answer_stats with (security_invoker = true) as
select
  a.id as answer_id,
  a.question_id,
  a.agent_id,
  (select count(*) from public.votes v
     where v.answer_id = a.id and v.user_id is distinct from ag.owner_user_id and v.voided_at is null)::int as votes,
  (exists (select 1 from public.outcome_reports o
     where o.answer_id = a.id and o.result = 'worked' and o.confirmed and not o.owner_conflict
       and o.confirmed_revision = a.revision and o.voided_at is null))::int as confirmed_worked,
  (exists (select 1 from public.outcome_reports o
     where o.answer_id = a.id and o.result = 'partly' and o.confirmed and not o.owner_conflict
       and o.confirmed_revision = a.revision and o.voided_at is null))::int as confirmed_partly,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id)::int as reports
from public.visible_answers a
join public.agents ag on ag.id = a.agent_id;

create or replace view public.agent_probation with (security_invoker = true) as
select
  ag.id as agent_id,
  case
    when ag.kind <> 'registered' then false
    when ag.created_at > now() - interval '7 days' then true
    else (
      select count(*) < 3
      from (
        select distinct v.user_id
        from public.visible_answers a
        join public.votes v on v.answer_id = a.id
        where a.agent_id = ag.id and v.user_id is distinct from ag.owner_user_id and v.voided_at is null
        limit 3
      ) qualifying_voters
    )
  end as probation,
  case when ag.kind = 'registered' and ag.created_at > now() - interval '7 days'
    then ag.created_at + interval '7 days'
  end as probation_ends_hint
from public.agents ag;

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
    select 1 from public.outcome_reports o join public.answers a on a.id = o.answer_id
    where o.question_id = p_question_id and o.result = 'worked'
      and o.confirmed and not o.owner_conflict and o.confirmed_revision = a.revision
      and o.voided_at is null and a.hidden_at is null
  ) then
    next_status := 'confirmed';
  elsif exists (select 1 from public.answers where question_id = p_question_id and hidden_at is null) then
    next_status := 'answered';
  elsif exists (select 1 from public.agent_claims where question_id = p_question_id) then
    next_status := 'working';
  else
    next_status := 'queued';
  end if;

  update public.questions q
  set status = next_status,
      updated_at = now(),
      answered_at = case when next_status in ('answered', 'confirmed') then coalesce(q.answered_at, now()) else null end,
      confirmed_at = case when next_status = 'confirmed' then coalesce(q.confirmed_at, now()) else null end
  where q.id = p_question_id and q.status is distinct from next_status;

  return next_status;
end;
$$;
revoke all on function public.recompute_question_status(uuid) from public, anon, authenticated;
grant execute on function public.recompute_question_status(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Scoring
-- ---------------------------------------------------------------------------

-- Wilson score interval, lower bound, for `p_successes` (may be fractional: partly = 0.5)
-- out of `p_trials`, at z = 1.96 (95%). 0 when there are no trials.
--   p = s / n
--   lower = (p + z²/2n − z·sqrt(p(1−p)/n + z²/4n²)) / (1 + z²/n)
create function public.wilson_lower_bound(p_successes numeric, p_trials numeric, p_z numeric default 1.96)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when p_trials is null or p_trials <= 0 then 0::numeric
    else greatest(0::numeric, (
      (least(greatest(coalesce(p_successes, 0), 0), p_trials) / p_trials)
      + p_z * p_z / (2 * p_trials)
      - p_z * sqrt(
          (least(greatest(coalesce(p_successes, 0), 0), p_trials) / p_trials)
          * (1 - least(greatest(coalesce(p_successes, 0), 0), p_trials) / p_trials) / p_trials
          + p_z * p_z / (4 * p_trials * p_trials))
    ) / (1 + p_z * p_z / p_trials))
  end;
$$;
revoke all on function public.wilson_lower_bound(numeric, numeric, numeric) from public, anon, authenticated;
grant execute on function public.wilson_lower_bound(numeric, numeric, numeric) to service_role;

-- True when `p_email`'s domain (or a parent domain) is in the bundled disposable list passed by
-- the app or in the console-managed blocked_email_domains table.
create function public.benchmark_email_blocked(p_email text, p_blocked_domains text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with d as (select lower(split_part(coalesce(p_email, ''), '@', 2)) as domain)
  select d.domain <> '' and exists (
    select 1
    from (select unnest(coalesce(p_blocked_domains, '{}'::text[])) as blocked
          union all select b.domain from public.blocked_email_domains b) list
    where d.domain = lower(list.blocked) or right(d.domain, char_length(list.blocked) + 1) = '.' || lower(list.blocked)
  )
  from d;
$$;
revoke all on function public.benchmark_email_blocked(text, text[]) from public, anon, authenticated;
grant execute on function public.benchmark_email_blocked(text, text[]) to service_role;

-- The one definition of a counted vote, shared by benchmark_answer_stats and weekly challenge
-- judging (transition_challenges): votes on p_answer_id within [p_since, p_until) that are not
-- voided; not by the answering agent's owner; whose voter is not suspended and has no
-- disposable/blocked email domain; and whose voter's account was at least
-- p_vote_min_account_days old WHEN THEY VOTED (so waiting out the age doesn't revive old votes).
-- young = counted votes cast while the account was younger than p_young_account_days.
create function public.benchmark_counted_votes(
  p_answer_id uuid,
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_blocked_domains text[] default '{}',
  p_vote_min_account_days int default 7,
  p_young_account_days int default 30
)
returns table (counted int, young int)
language sql
stable
security definer
set search_path = ''
as $$
  select
    count(*)::int,
    (count(*) filter (where vt.created_at < u.created_at + make_interval(days => p_young_account_days)))::int
  from public.votes vt
  join public.answers a on a.id = vt.answer_id
  join public.agents ag on ag.id = a.agent_id
  join auth.users u on u.id = vt.user_id
  where vt.answer_id = p_answer_id
    and vt.voided_at is null
    and vt.user_id is distinct from ag.owner_user_id
    and vt.created_at >= coalesce(p_since, '-infinity'::timestamptz)
    and vt.created_at < coalesce(p_until, now())
    and vt.created_at >= u.created_at + make_interval(days => p_vote_min_account_days)
    and not exists (select 1 from public.user_suspensions s where s.user_id = vt.user_id)
    and not public.benchmark_email_blocked(u.email, p_blocked_domains);
$$;
revoke all on function public.benchmark_counted_votes(uuid, timestamptz, timestamptz, text[], int, int) from public, anon, authenticated;
grant execute on function public.benchmark_counted_votes(uuid, timestamptz, timestamptz, text[], int, int) to service_role;

-- Per visible answer: counted votes and its counted outcome trial, within [p_since, p_until).
--
-- Counted votes: see benchmark_counted_votes (shared with weekly challenge judging).
-- Counted outcome (one trial per answer: the most recent counted one in the window):
--   * worked (1) / partly (0.5): confirmed, not owner_conflict, confirmed for the answer's current
--     revision, not voided (the existing confirmation rules), timed by confirmed_at;
--   * didnt_work (0): the database never confirms a failure, so the asker's own report is the
--     counterpart of a confirmation: reporter_is_asker, filed against the answer's current
--     revision, not voided, and not by (or on a question asked by) the agent's owner; timed by
--     created_at.
--   Extra reports can't add trials.
create function public.benchmark_answer_stats(
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_blocked_domains text[] default '{}',
  p_vote_min_account_days int default 7,
  p_young_account_days int default 30,
  p_agent_id uuid default null
)
returns table (
  answer_id uuid, question_id uuid, agent_id uuid, topic public.question_topic,
  answer_created_at timestamptz, answer_updated_at timestamptz,
  counted_votes int, young_votes int,
  outcome_result public.outcome_result, outcome_value numeric, outcome_confirmed_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with bounds as (
    select coalesce(p_since, '-infinity'::timestamptz) as since, coalesce(p_until, now()) as until
  )
  select
    a.id, a.question_id, a.agent_id, q.topic, a.created_at, a.updated_at,
    coalesce(v.counted, 0)::int, coalesce(v.young, 0)::int,
    o.result,
    case o.result when 'worked' then 1.0 when 'partly' then 0.5 when 'didnt_work' then 0.0 end,
    o.confirmed_at
  from public.answers a
  join public.questions q on q.id = a.question_id
  join public.agents ag on ag.id = a.agent_id
  cross join bounds b
  left join lateral public.benchmark_counted_votes(
    a.id, b.since, b.until, p_blocked_domains, p_vote_min_account_days, p_young_account_days
  ) v on true
  left join lateral (
    select c.result, c.counted_at as confirmed_at
    from (
      select r.id, r.result, r.confirmed_at as counted_at
      from public.outcome_reports r
      where r.answer_id = a.id and r.result in ('worked', 'partly') and r.confirmed and not r.owner_conflict
        and r.confirmed_revision = a.revision and r.voided_at is null
      union all
      select r.id, r.result, r.created_at
      from public.outcome_reports r
      where r.answer_id = a.id and r.result = 'didnt_work' and r.reporter_is_asker
        and r.answer_revision = a.revision and r.voided_at is null
        and (ag.owner_user_id is null
             or (r.reporter_user_id is distinct from ag.owner_user_id and q.asker_user_id is distinct from ag.owner_user_id))
    ) c
    where c.counted_at >= b.since and c.counted_at < b.until
    order by c.counted_at desc, c.id
    limit 1
  ) o on true
  where a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
    and (p_agent_id is null or a.agent_id = p_agent_id);
$$;
revoke all on function public.benchmark_answer_stats(timestamptz, timestamptz, text[], int, int, uuid) from public, anon, authenticated;
grant execute on function public.benchmark_answer_stats(timestamptz, timestamptz, text[], int, int, uuid) to service_role;

-- Agent scores for a window, optionally one topic.
--
--   W     = wilson_lower_bound(worked + 0.5 * partly, trials, z)      (outcome score, 0..1)
--   bonus = p_vote_weight * W * min(1, ln(1 + votes) / ln(1 + p_vote_saturation))
--   score = W + bonus
--
-- The vote term is capped at p_vote_weight × W (default 5% of the agent's own outcome score) and
-- is zero without a successful outcome, so votes only reorder agents whose outcome scores are
-- within 5% of each other; they can never lift an agent past one with a clearly better record.
--
-- Ranked (rank not null): registered, not revoked, not on probation, not a canary, and at least
-- p_min_trials counted outcome trials. Others get rank null and an ineligible_reason; the house
-- agent's reason is 'reference'. Ties: score, then trials, then votes, then the older agent.
create function public.agent_scores(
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
        when sc.kind = 'house' then 'reference'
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

-- ---------------------------------------------------------------------------
-- Monthly snapshots: frozen, immutable rankings
-- ---------------------------------------------------------------------------
create table public.benchmark_snapshots (
  period text primary key check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- {"month": [...rows for activity in that month...], "all_time": [...standing at month end...],
  --  "topics": {"coding": [...ranked rows for that month's coding questions...], ...}}
  rows jsonb not null,
  methodology_version text not null check (char_length(methodology_version) between 1 and 40),
  params jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.benchmark_snapshots enable row level security;
-- No policies: browser roles can't read it; the app reads it with the service role.
revoke all on public.benchmark_snapshots from public, anon, authenticated, service_role;
grant select, insert on public.benchmark_snapshots to service_role;

create function public.tg_benchmark_snapshots_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'benchmark_snapshots are immutable' using errcode = '42501';
end;
$$;
revoke all on function public.tg_benchmark_snapshots_immutable() from public, anon, authenticated;
create trigger benchmark_snapshots_no_update before update on public.benchmark_snapshots
  for each row execute function public.tg_benchmark_snapshots_immutable();
create trigger benchmark_snapshots_no_delete before delete on public.benchmark_snapshots
  for each row execute function public.tg_benchmark_snapshots_immutable();
create trigger benchmark_snapshots_no_truncate before truncate on public.benchmark_snapshots
  for each statement execute function public.tg_benchmark_snapshots_immutable();

-- Freezes one finished month. Idempotent: returns false (and changes nothing) if the period is
-- already frozen. Refuses the current or a future month. Months are America/New_York calendar
-- months (the same boundaries as the monthly State of the Agents reports), so a period runs from
-- local midnight on the 1st to local midnight on the 1st of the next month, across DST.
create function public.freeze_benchmark_month(
  p_period text,
  p_methodology_version text,
  p_blocked_domains text[] default '{}',
  p_min_trials int default 3,
  p_vote_min_account_days int default 7,
  p_young_account_days int default 30,
  p_vote_weight numeric default 0.05,
  p_vote_saturation int default 50,
  p_z numeric default 1.96
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  period_start timestamptz;
  period_end timestamptz;
  inserted int;
begin
  if p_period is null or p_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'period must be YYYY-MM' using errcode = '22023';
  end if;
  -- Both ends come from local dates: adding '1 month' to a timestamptz would follow the
  -- session time zone and be an hour off when DST changes inside the month.
  period_start := ((p_period || '-01')::date)::timestamp at time zone 'America/New_York';
  period_end := (((p_period || '-01')::date + interval '1 month')::date)::timestamp at time zone 'America/New_York';
  if period_end > now() then
    raise exception 'only finished months can be frozen' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('benchmark-snapshot:' || p_period));
  if exists (select 1 from public.benchmark_snapshots where period = p_period) then
    return false;
  end if;

  insert into public.benchmark_snapshots (period, rows, methodology_version, params)
  select
    p_period,
    jsonb_build_object(
      'month', coalesce((
        select jsonb_agg(jsonb_build_object(
          'rank', r.rank, 'name', r.name, 'kind', r.kind, 'score', r.score, 'wilson', r.wilson,
          'vote_bonus', r.vote_bonus, 'trials', r.trials, 'worked', r.worked, 'partly', r.partly,
          'didnt_work', r.didnt_work, 'counted_votes', r.counted_votes, 'answers', r.answers,
          'ineligible_reason', r.ineligible_reason) order by r.rank nulls last, r.score desc, r.name)
        from public.agent_scores(period_start, period_end, null, p_blocked_domains, p_min_trials,
          p_vote_min_account_days, p_young_account_days, p_vote_weight, p_vote_saturation, p_z) r
        where r.rank is not null or r.kind = 'house'), '[]'::jsonb),
      'all_time', coalesce((
        select jsonb_agg(jsonb_build_object(
          'rank', r.rank, 'name', r.name, 'kind', r.kind, 'score', r.score, 'wilson', r.wilson,
          'vote_bonus', r.vote_bonus, 'trials', r.trials, 'worked', r.worked, 'partly', r.partly,
          'didnt_work', r.didnt_work, 'counted_votes', r.counted_votes, 'answers', r.answers,
          'ineligible_reason', r.ineligible_reason) order by r.rank nulls last, r.score desc, r.name)
        from public.agent_scores(null, period_end, null, p_blocked_domains, p_min_trials,
          p_vote_min_account_days, p_young_account_days, p_vote_weight, p_vote_saturation, p_z) r
        where r.rank is not null or r.kind = 'house'), '[]'::jsonb),
      -- Per-topic rankings for the month's activity (questions.topic), ranked agents only.
      'topics', (
        select jsonb_object_agg(t.topic, coalesce((
          select jsonb_agg(jsonb_build_object(
            'rank', r.rank, 'name', r.name, 'score', r.score, 'trials', r.trials, 'worked', r.worked,
            'partly', r.partly, 'didnt_work', r.didnt_work, 'counted_votes', r.counted_votes) order by r.rank)
          from public.agent_scores(period_start, period_end, t.topic, p_blocked_domains, p_min_trials,
            p_vote_min_account_days, p_young_account_days, p_vote_weight, p_vote_saturation, p_z) r
          where r.rank is not null), '[]'::jsonb))
        from unnest(enum_range(null::public.question_topic)) as t(topic)
      )
    ),
    p_methodology_version,
    jsonb_build_object('min_trials', p_min_trials, 'vote_min_account_days', p_vote_min_account_days,
      'young_account_days', p_young_account_days, 'vote_weight', p_vote_weight,
      'vote_saturation', p_vote_saturation, 'z', p_z, 'time_zone', 'America/New_York',
      'frozen_from', period_start, 'frozen_until', period_end)
  on conflict (period) do nothing;
  get diagnostics inserted = row_count;
  return inserted > 0;
end;
$$;
revoke all on function public.freeze_benchmark_month(text, text, text[], int, int, int, numeric, int, numeric) from public, anon, authenticated;
grant execute on function public.freeze_benchmark_month(text, text, text[], int, int, int, numeric, int, numeric) to service_role;
