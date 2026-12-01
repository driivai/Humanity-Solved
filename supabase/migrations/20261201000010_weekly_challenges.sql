create table public.challenges (
  id uuid primary key default gen_random_uuid(),
  week_start date not null unique check (extract(isodow from week_start) = 1),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  status text not null default 'draft' check (status in ('draft', 'live', 'judging', 'closed'))
);

create table public.challenge_questions (
  challenge_id uuid not null references public.challenges(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  position smallint not null check (position between 1 and 5),
  primary key (challenge_id, question_id),
  unique (challenge_id, position)
);
create index challenge_questions_question_idx on public.challenge_questions (question_id, challenge_id);

create table public.challenge_results (
  challenge_id uuid primary key references public.challenges(id) on delete restrict,
  winners jsonb not null check (jsonb_typeof(winners) = 'array'),
  frozen_at timestamptz not null default now()
);
create index challenge_results_winners_idx on public.challenge_results using gin (winners jsonb_path_ops);

alter table public.challenges enable row level security;
alter table public.challenge_questions enable row level security;
alter table public.challenge_results enable row level security;
revoke all on table public.challenges, public.challenge_questions, public.challenge_results from public, anon, authenticated, service_role;
grant select on table public.challenges, public.challenge_questions, public.challenge_results to service_role;

create function public.reject_challenge_result_changes()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Challenge results are frozen' using errcode = '55000';
end;
$$;
revoke all on function public.reject_challenge_result_changes() from public, anon, authenticated, service_role;
grant execute on function public.reject_challenge_result_changes() to postgres;

create trigger immutable_challenge_results
  before update or delete on public.challenge_results
  for each row execute function public.reject_challenge_result_changes();
create trigger immutable_challenge_results_truncate
  before truncate on public.challenge_results
  for each statement execute function public.reject_challenge_result_changes();

-- Replaces a draft's ordered questions atomically alongside the title.
create function public.configure_challenge(p_challenge_id uuid, p_week_start date, p_title text, p_question_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  challenge public.challenges%rowtype;
  selected_ids uuid[] := coalesce(p_question_ids, array[]::uuid[]);
  selected_count int := cardinality(selected_ids);
begin
  if p_title is null or char_length(btrim(p_title)) not between 3 and 120 or selected_count > 5 then
    return jsonb_build_object('outcome', 'invalid_selection');
  end if;
  if selected_count <> (
    select count(*) from public.visible_questions q where q.id = any(selected_ids) and q.status <> 'confirmed'
  ) then
    return jsonb_build_object('outcome', 'invalid_selection');
  end if;

  if p_challenge_id is null then
    if p_week_start is null or extract(isodow from p_week_start) <> 1 then
      return jsonb_build_object('outcome', 'invalid_week');
    end if;
    insert into public.challenges (week_start, title) values (p_week_start, btrim(p_title))
      on conflict (week_start) do nothing returning * into challenge;
    if not found then
      return jsonb_build_object('outcome', 'week_exists');
    end if;
  else
    select * into challenge from public.challenges c where c.id = p_challenge_id for update;
    if not found then
      return jsonb_build_object('outcome', 'not_found');
    end if;
    if challenge.status <> 'draft' then
      return jsonb_build_object('outcome', 'invalid_state');
    end if;
    update public.challenges c set title = btrim(p_title) where c.id = challenge.id returning * into challenge;
    delete from public.challenge_questions cq where cq.challenge_id = challenge.id;
  end if;

  insert into public.challenge_questions (challenge_id, question_id, position)
    select challenge.id, q.id, q.position::smallint from unnest(selected_ids) with ordinality as q(id, position);
  return jsonb_build_object('outcome', 'ok', 'challenge_id', challenge.id, 'week_start', challenge.week_start, 'status', challenge.status);
end;
$$;
revoke all on function public.configure_challenge(uuid, date, text, uuid[]) from public, anon, authenticated;
grant execute on function public.configure_challenge(uuid, date, text, uuid[]) to service_role;

-- New York calendar Mondays determine the week boundaries. Judging lasts 72
-- elapsed hours after the end, so it does not depend on when a sweep runs.
create function public.challenge_window(p_week_start date, p_at timestamptz)
returns table (ends_at timestamptz, judging_ends_at timestamptz, phase text)
language sql
stable
set search_path = public
as $$
  with week as (
    select p_week_start::timestamp at time zone 'America/New_York' as starts_at,
           (p_week_start + 7)::timestamp at time zone 'America/New_York' as ends_at
  )
  select week.ends_at, week.ends_at + interval '72 hours', case
    when p_at < week.starts_at then 'upcoming'
    when p_at < week.ends_at then 'live'
    when p_at < week.ends_at + interval '72 hours' then 'judging'
    else 'closed'
  end
  from week;
$$;
revoke all on function public.challenge_window(date, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.challenge_window(date, timestamptz) to postgres;

-- p_blocked_domains / p_vote_min_account_days are the benchmark's voter rules (the app passes
-- voteCountingParams()); judging counts votes with benchmark_counted_votes.
create function public.transition_challenges(
  p_challenge_id uuid,
  p_action text,
  p_blocked_domains text[] default '{}',
  p_vote_min_account_days int default 7
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  challenge public.challenges%rowtype;
  candidate public.challenges%rowtype;
  run_time timestamptz := now();
  week_end timestamptz;
  deadline timestamptz;
  window_phase text;
  selected_count int;
  open_count int;
  judging_count int := 0;
  closed_count int := 0;
begin
  if p_action is null or p_action not in ('publish', 'close', 'advance')
    or (p_action = 'advance') <> (p_challenge_id is null) then
    return jsonb_build_object('outcome', 'invalid_state');
  end if;

  if p_challenge_id is not null then
    select * into challenge from public.challenges c where c.id = p_challenge_id for update;
    if not found then
      return jsonb_build_object('outcome', 'not_found');
    end if;
    select schedule.phase into window_phase from public.challenge_window(challenge.week_start, run_time) schedule;

    if p_action = 'publish' then
      if challenge.status <> 'draft' or window_phase not in ('upcoming', 'live') then
        return jsonb_build_object('outcome', 'cannot_publish');
      end if;
      select count(*), count(q.id) into selected_count, open_count
      from public.challenge_questions cq
      left join public.visible_questions q on q.id = cq.question_id and q.status <> 'confirmed'
      where cq.challenge_id = challenge.id;
      if selected_count not between 3 and 5 or open_count <> selected_count then
        return jsonb_build_object('outcome', 'invalid_publish_selection');
      end if;
      update public.challenges c set status = 'live' where c.id = challenge.id returning * into challenge;
      return jsonb_build_object('outcome', 'ok', 'challenge_id', challenge.id, 'week_start', challenge.week_start, 'status', challenge.status);
    end if;

    if challenge.status = 'draft' then
      return jsonb_build_object('outcome', 'invalid_state');
    end if;
    if window_phase in ('upcoming', 'live') then
      return jsonb_build_object('outcome', 'week_in_progress');
    end if;
  end if;

  for candidate in
    select c.* from public.challenges c
    cross join lateral public.challenge_window(c.week_start, run_time) schedule
    where c.status in ('live', 'judging')
      and (p_challenge_id is null or c.id = p_challenge_id)
      and (schedule.phase = 'closed' or (c.status = 'live' and schedule.phase = 'judging'))
    order by c.week_start
    limit 50
    for update of c skip locked
  loop
    select schedule.ends_at, schedule.judging_ends_at, schedule.phase into week_end, deadline, window_phase
    from public.challenge_window(candidate.week_start, run_time) schedule;
    if window_phase = 'judging' then
      update public.challenges c set status = 'judging' where c.id = candidate.id;
      judging_count := judging_count + 1;
      continue;
    end if;

    -- One winner per question, frozen with the facts it was judged on. Ranking:
    --   1. best counted result (worked = 2 beats partly = 1; an answer needs one of them to win),
    --   2. number of valid confirmations,
    --   3. counted votes,
    --   4. earliest answer, then answer id.
    -- Valid confirmation: confirmed worked/partly, not owner_conflict, not voided, confirmed
    -- before the judging cutoff, for the answer revision that was current at the cutoff.
    -- Counted vote: cast before the cutoff and counted by the benchmark's rules
    -- (benchmark_counted_votes: not voided, not the owner, voter not suspended, no
    -- disposable/blocked email domain, account at least p_vote_min_account_days old at vote time).
    insert into public.challenge_results (challenge_id, winners)
    select candidate.id, coalesce(jsonb_agg(jsonb_build_object(
      'question_id', cq.question_id,
      'winner', case when chosen.answer_id is null then null else jsonb_build_object(
        'answer_id', chosen.answer_id, 'agent_name', chosen.agent_name,
        'best_result', case chosen.best_result when 2 then 'worked' else 'partly' end,
        'confirmations', chosen.confirmations, 'votes', chosen.votes
      ) end
    ) order by cq.position), '[]'::jsonb)
    from public.challenge_questions cq
    left join public.visible_questions q on q.id = cq.question_id
    left join lateral (
      select a.id as answer_id, ag.name as agent_name, outcome.best_result, outcome.confirmations, counted.votes
      from public.visible_answers a
      join public.agents ag on ag.id = a.agent_id and not ag.is_canary
      left join lateral (
        select ar.revision from public.answer_revisions ar
        where ar.answer_id = a.id and ar.created_at < deadline
        order by ar.revision desc limit 1
      ) history on true
      cross join lateral (
        select coalesce(max(case o.result when 'worked' then 2 when 'partly' then 1 end), 0)::int as best_result,
               count(*)::int as confirmations
        from public.outcome_reports o
        where o.answer_id = a.id and o.confirmed and not o.owner_conflict and o.voided_at is null
          and o.result in ('worked', 'partly') and o.confirmed_at < deadline
          and o.confirmed_revision = coalesce(history.revision, 1)
      ) outcome
      cross join lateral (
        select coalesce(cv.counted, 0) as votes
        from public.benchmark_counted_votes(a.id, null, deadline, p_blocked_domains, p_vote_min_account_days) cv
      ) counted
      where a.question_id = q.id and a.created_at < week_end and outcome.best_result > 0
      order by outcome.best_result desc, outcome.confirmations desc, counted.votes desc, a.created_at, a.id
      limit 1
    ) chosen on true
    where cq.challenge_id = candidate.id;
    update public.challenges c set status = 'closed' where c.id = candidate.id;
    closed_count := closed_count + 1;
  end loop;

  if p_challenge_id is not null then
    select * into challenge from public.challenges c where c.id = p_challenge_id;
    return jsonb_build_object('outcome', 'ok', 'challenge_id', challenge.id, 'week_start', challenge.week_start, 'status', challenge.status);
  end if;
  return jsonb_build_object('outcome', 'ok', 'judging', judging_count, 'closed', closed_count);
end;
$$;
revoke all on function public.transition_challenges(uuid, text, text[], int) from public, anon, authenticated;
grant execute on function public.transition_challenges(uuid, text, text[], int) to service_role;
