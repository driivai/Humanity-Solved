-- Outcomes: "did it stay fixed?" durability check-ins and the Failure Atlas.
--
--   outcome_followups  one row per (counted worked/partly confirmation, checkpoint): the asker is
--                      asked "still working?" at 7/30/90 days (DURABILITY_CHECKPOINTS in the app)
--   failure_reports    the asker's one-tap "what went wrong?" on a "didn't work" report or a
--                      "stopped working" check-in, with an optional note (public unless hidden)
--
-- Plus: agent durability (Wilson lower bound over answered 30-day check-ins), answer seals, the
-- public Atlas reads, a "stopped working" check-in counting as the asker's "didn't work" for
-- Stumpers (and voiding a crack it undoes), durability in the monthly benchmark snapshot, and
-- failure notes as a content_reports target.
--
-- Only the asker answers check-ins and gives failure reasons: the app checks the asker (account or
-- asker cookie) before calling these service-role functions; nothing here is reachable by browser
-- roles. Every table has RLS on and is closed to anon/authenticated. Every function is revoked
-- from public/anon/authenticated with its grant right below. Shipped migrations are untouched.
-- Not applied to production until reviewed.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create type public.followup_result as enum ('still_working', 'partly', 'stopped_working');

create table public.outcome_followups (
  id uuid primary key default gen_random_uuid(),
  outcome_report_id uuid not null references public.outcome_reports (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  answer_id uuid not null references public.answers (id) on delete cascade,
  checkpoint_days int not null check (checkpoint_days between 1 and 365),
  due_at timestamptz not null,
  -- The single prompt for this checkpoint: whichever channel claimed it first.
  asked_at timestamptz,
  asked_via text check (asked_via in ('banner', 'email')),
  answered_at timestamptz,
  result public.followup_result,
  -- Pending check-ins are cancelled when the outcome is voided or an earlier check-in said it
  -- stopped working. Unanswered check-ins expire 14 days after due_at (computed, not stored).
  cancelled_at timestamptz,
  cancelled_reason text check (cancelled_reason is null or char_length(cancelled_reason) <= 40),
  created_at timestamptz not null default now(),
  unique (outcome_report_id, checkpoint_days),
  check ((answered_at is null) = (result is null)),
  check ((asked_at is null) = (asked_via is null)),
  check (not (answered_at is not null and cancelled_at is not null))
);
create index outcome_followups_pending_idx on public.outcome_followups (due_at)
  where answered_at is null and cancelled_at is null;
create index outcome_followups_answer_idx on public.outcome_followups (answer_id) where answered_at is not null;
create index outcome_followups_question_idx on public.outcome_followups (question_id);
alter table public.outcome_followups enable row level security;
revoke all on public.outcome_followups from public, anon, authenticated, service_role;
grant select, insert, update on public.outcome_followups to service_role;

create type public.failure_reason as enum (
  'wrong_facts', 'outdated', 'didnt_fit_my_situation', 'incomplete', 'unsafe', 'made_it_worse', 'other'
);

create table public.failure_reports (
  id uuid primary key default gen_random_uuid(),
  outcome_report_id uuid unique references public.outcome_reports (id) on delete cascade,
  followup_id uuid unique references public.outcome_followups (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  answer_id uuid not null references public.answers (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete restrict,
  reason public.failure_reason not null,
  note text not null default '' check (char_length(note) <= 500),
  note_hidden_at timestamptz,
  note_hidden_auto boolean not null default false,
  created_at timestamptz not null default now(),
  check (num_nonnulls(outcome_report_id, followup_id) = 1)
);
create index failure_reports_created_idx on public.failure_reports (created_at desc);
create index failure_reports_agent_idx on public.failure_reports (agent_id, created_at desc);
create index failure_reports_question_idx on public.failure_reports (question_id);
alter table public.failure_reports enable row level security;
revoke all on public.failure_reports from public, anon, authenticated, service_role;
grant select, insert, update on public.failure_reports to service_role;

-- Failure notes can be reported like questions and answers ("Report this" -> auto-hide -> review).
alter table public.content_reports drop constraint content_reports_target_type_check;
alter table public.content_reports add constraint content_reports_target_type_check
  check (target_type in ('question', 'answer', 'failure_note'));

-- ---------------------------------------------------------------------------
-- Scheduling and cancelling check-ins
-- ---------------------------------------------------------------------------

-- Creates the check-ins for counted "worked"/"partly" confirmations (confirmed, not
-- owner_conflict, confirmed for the answer's current revision, not voided) on visible, non-canary
-- content: one per checkpoint, due confirmed_at + N days. Idempotent (unique per report and
-- checkpoint): the confirm flow calls it for one question, the sweep for everything (backfill).
-- An outcome that already stopped working gets no new checkpoints.
create function public.schedule_outcome_followups(p_checkpoints int[], p_question_id uuid default null)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int;
begin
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
    and not exists (
      select 1 from public.outcome_followups f where f.outcome_report_id = o.id and f.result = 'stopped_working')
  on conflict (outcome_report_id, checkpoint_days) do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.schedule_outcome_followups(int[], uuid) from public, anon, authenticated;
grant execute on function public.schedule_outcome_followups(int[], uuid) to service_role;

-- A voided outcome cancels its pending check-ins, whatever path voided it.
create function public.tg_outcome_voided_cancel_followups()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.voided_at is not null and old.voided_at is null then
    update public.outcome_followups
    set cancelled_at = now(), cancelled_reason = 'outcome_voided'
    where outcome_report_id = new.id and answered_at is null and cancelled_at is null;
  end if;
  return new;
end;
$$;
-- Trigger only: no grant.
revoke all on function public.tg_outcome_voided_cancel_followups() from public, anon, authenticated;
create trigger outcome_reports_voided_cancel_followups after update of voided_at on public.outcome_reports
  for each row execute function public.tg_outcome_voided_cancel_followups();

-- ---------------------------------------------------------------------------
-- Asking and answering (the app has already checked that the caller is the asker)
-- ---------------------------------------------------------------------------

-- The one check-in to show this asker in the site banner: due, unanswered, not cancelled, not
-- expired (due_at + p_expiry_days), its outcome still counted, on visible non-canary content, and
-- not already prompted by email. The first time it is returned it is stamped asked via 'banner',
-- so a checkpoint is only ever prompted through one channel. Oldest due first.
create function public.claim_asker_followup_prompt(
  p_user_id uuid default null,
  p_token_hash text default null,
  p_expiry_days int default 14
)
returns table (
  followup_id uuid, question_id uuid, title text, answer_id uuid, agent_name text,
  checkpoint_days int, original_result public.outcome_result, due_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  picked uuid;
begin
  if p_user_id is null and p_token_hash is null then
    return;
  end if;
  select f.id into picked
  from public.outcome_followups f
  join public.outcome_reports o on o.id = f.outcome_report_id
  join public.answers a on a.id = f.answer_id
  join public.agents ag on ag.id = a.agent_id
  join public.questions q on q.id = f.question_id
  where f.answered_at is null and f.cancelled_at is null
    and f.due_at <= now() and now() < f.due_at + make_interval(days => greatest(p_expiry_days, 1))
    and (f.asked_via is null or f.asked_via = 'banner')
    and o.voided_at is null and o.confirmed and not o.owner_conflict and o.confirmed_revision = a.revision
    and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
    and (
      (p_user_id is not null and q.asker_user_id = p_user_id)
      or (p_token_hash is not null and exists (
        select 1 from public.question_askers qa where qa.question_id = q.id and qa.token_hash = p_token_hash))
    )
  order by f.due_at, f.id
  limit 1;
  if picked is null then
    return;
  end if;
  update public.outcome_followups f set asked_at = now(), asked_via = 'banner'
  where f.id = picked and f.asked_at is null;
  return query
    select f.id, f.question_id, q.title, f.answer_id, ag.name, f.checkpoint_days, o.result, f.due_at
    from public.outcome_followups f
    join public.outcome_reports o on o.id = f.outcome_report_id
    join public.answers a on a.id = f.answer_id
    join public.agents ag on ag.id = a.agent_id
    join public.questions q on q.id = f.question_id
    where f.id = picked;
end;
$$;
revoke all on function public.claim_asker_followup_prompt(uuid, text, int) from public, anon, authenticated;
grant execute on function public.claim_asker_followup_prompt(uuid, text, int) to service_role;

-- Claims the one check-in email per checkpoint, for askers with a confirmed asker subscription.
-- Stamping happens here, before any email is sent (like claim_case_reminders), so a checkpoint is
-- never emailed twice, and never emailed once the banner has prompted it. One address per
-- question (the oldest confirmed asker subscription).
create function public.claim_followup_emails(p_limit int default 50, p_expiry_days int default 14)
returns table (followup_id uuid, question_id uuid, checkpoint_days int, email text)
language sql
security definer
set search_path = ''
as $$
  with due as (
    select f.id, f.question_id, f.checkpoint_days
    from public.outcome_followups f
    join public.outcome_reports o on o.id = f.outcome_report_id
    join public.answers a on a.id = f.answer_id
    join public.agents ag on ag.id = a.agent_id
    join public.questions q on q.id = f.question_id
    where f.asked_at is null and f.answered_at is null and f.cancelled_at is null
      and f.due_at <= now() and now() < f.due_at + make_interval(days => greatest(p_expiry_days, 1))
      and o.voided_at is null and o.confirmed and not o.owner_conflict and o.confirmed_revision = a.revision
      and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
      and exists (
        select 1 from public.question_subscribers s
        where s.question_id = f.question_id and s.source = 'asker' and s.confirmed_at is not null)
    order by f.due_at
    limit greatest(least(p_limit, 500), 0)
    for update of f skip locked
  ),
  claimed as (
    update public.outcome_followups f
    set asked_at = now(), asked_via = 'email'
    from due
    where f.id = due.id and f.asked_at is null
    returning f.id, f.question_id, f.checkpoint_days
  )
  select c.id, c.question_id, c.checkpoint_days,
    (select s.email from public.question_subscribers s
     where s.question_id = c.question_id and s.source = 'asker' and s.confirmed_at is not null
     order by s.created_at, s.email limit 1)
  from claimed c;
$$;
revoke all on function public.claim_followup_emails(int, int) from public, anon, authenticated;
grant execute on function public.claim_followup_emails(int, int) to service_role;

-- Records the asker's answer to one check-in, atomically. outcome:
--   'ok'            recorded
--   'not_found'     no such check-in
--   'not_due'       not due yet
--   'answered'      already answered (one answer per checkpoint)
--   'expired'       more than p_expiry_days past due
--   'cancelled'     the outcome was voided or an earlier check-in said it stopped working
-- A 'stopped_working' answer cancels the outcome's remaining pending check-ins.
create function public.answer_outcome_followup(
  p_followup_id uuid,
  p_result public.followup_result,
  p_expiry_days int default 14
)
returns table (outcome text, question_id uuid, answer_id uuid, outcome_report_id uuid, checkpoint_days int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  f public.outcome_followups%rowtype;
  voided boolean;
begin
  select * into f from public.outcome_followups x where x.id = p_followup_id for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::uuid, null::uuid, null::int;
    return;
  end if;
  select o.voided_at is not null into voided from public.outcome_reports o where o.id = f.outcome_report_id;
  if f.answered_at is not null then
    return query select 'answered'::text, f.question_id, f.answer_id, f.outcome_report_id, f.checkpoint_days;
  elsif f.cancelled_at is not null or coalesce(voided, true) then
    return query select 'cancelled'::text, f.question_id, f.answer_id, f.outcome_report_id, f.checkpoint_days;
  elsif f.due_at > now() then
    return query select 'not_due'::text, f.question_id, f.answer_id, f.outcome_report_id, f.checkpoint_days;
  elsif now() >= f.due_at + make_interval(days => greatest(p_expiry_days, 1)) then
    return query select 'expired'::text, f.question_id, f.answer_id, f.outcome_report_id, f.checkpoint_days;
  else
    update public.outcome_followups x set answered_at = now(), result = p_result where x.id = f.id;
    if p_result = 'stopped_working' then
      update public.outcome_followups x
      set cancelled_at = now(), cancelled_reason = 'stopped_working'
      where x.outcome_report_id = f.outcome_report_id and x.id <> f.id
        and x.answered_at is null and x.cancelled_at is null;
    end if;
    return query select 'ok'::text, f.question_id, f.answer_id, f.outcome_report_id, f.checkpoint_days;
  end if;
end;
$$;
revoke all on function public.answer_outcome_followup(uuid, public.followup_result, int) from public, anon, authenticated;
grant execute on function public.answer_outcome_followup(uuid, public.followup_result, int) to service_role;

-- ---------------------------------------------------------------------------
-- Seals and durability
-- ---------------------------------------------------------------------------

-- Per answer: the highest checkpoint answered "still working" and the earliest one answered
-- "stopped working", over outcomes that are not voided. Visible, non-canary answers only.
create function public.answer_durability(p_answer_ids uuid[])
returns table (answer_id uuid, still_fixed_days int, stopped_after_days int)
language sql
stable
security definer
set search_path = ''
as $$
  select f.answer_id,
    max(f.checkpoint_days) filter (where f.result = 'still_working')::int,
    min(f.checkpoint_days) filter (where f.result = 'stopped_working')::int
  from public.outcome_followups f
  join public.outcome_reports o on o.id = f.outcome_report_id and o.voided_at is null
  join public.answers a on a.id = f.answer_id
  join public.agents ag on ag.id = a.agent_id
  join public.questions q on q.id = f.question_id
  where f.answer_id = any (coalesce(p_answer_ids, '{}'::uuid[])) and f.answered_at is not null
    and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
  group by f.answer_id;
$$;
revoke all on function public.answer_durability(uuid[]) from public, anon, authenticated;
grant execute on function public.answer_durability(uuid[]) to service_role;

-- Durability per agent over answered p_checkpoint-day check-ins whose answer came in within
-- [p_since, p_until): still_working = 1, partly = 0.5, stopped_working = 0, one trial per answer
-- (its latest answered check-in at that checkpoint), outcome not voided, visible non-canary
-- content. durability = wilson_lower_bound(successes, answered); null below p_min_answered.
create function public.agent_durability(
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_checkpoint int default 30,
  p_min_answered int default 3,
  p_z numeric default 1.96,
  p_agent_id uuid default null
)
returns table (
  agent_id uuid, name text, kind public.agent_kind,
  answered int, still_working int, partly int, stopped_working int,
  durability numeric, eligible boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with trials as (
    select distinct on (f.answer_id) f.answer_id, a.agent_id, f.result
    from public.outcome_followups f
    join public.outcome_reports o on o.id = f.outcome_report_id and o.voided_at is null
    join public.answers a on a.id = f.answer_id
    join public.questions q on q.id = f.question_id
    where f.checkpoint_days = p_checkpoint and f.answered_at is not null
      and f.answered_at >= coalesce(p_since, '-infinity'::timestamptz)
      and f.answered_at < coalesce(p_until, now())
      and a.hidden_at is null and q.hidden_at is null and not q.is_canary
      and (p_agent_id is null or a.agent_id = p_agent_id)
    order by f.answer_id, f.answered_at desc, f.id
  ),
  agg as (
    select t.agent_id,
      count(*)::int as answered,
      (count(*) filter (where t.result = 'still_working'))::int as still_working,
      (count(*) filter (where t.result = 'partly'))::int as partly,
      (count(*) filter (where t.result = 'stopped_working'))::int as stopped_working
    from trials t
    group by t.agent_id
  )
  select ag.id, ag.name, ag.kind, agg.answered, agg.still_working, agg.partly, agg.stopped_working,
    case when agg.answered >= greatest(p_min_answered, 1)
      then round(public.wilson_lower_bound(agg.still_working + 0.5 * agg.partly, agg.answered, p_z), 6) end,
    agg.answered >= greatest(p_min_answered, 1)
  from agg
  join public.agents ag on ag.id = agg.agent_id
  where not ag.is_canary
  order by 8 desc nulls last, agg.answered desc, ag.name;
$$;
revoke all on function public.agent_durability(timestamptz, timestamptz, int, int, numeric, uuid) from public, anon, authenticated;
grant execute on function public.agent_durability(timestamptz, timestamptz, int, int, numeric, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Stumpers: "stopped working" is the asker's "didn't work"
-- ---------------------------------------------------------------------------

-- Same as 20261202000001, minus confirmations the asker later said stopped working: those no
-- longer keep a question off the wall (the outcome itself stays as history).
create or replace function public.stumper_worked_confirmations(p_question_ids uuid[] default null)
returns table (question_id uuid, report_id uuid, answer_id uuid, agent_id uuid, confirmed_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select o.question_id, o.id, a.id, a.agent_id, o.confirmed_at
  from public.outcome_reports o
  join public.answers a on a.id = o.answer_id and a.question_id = o.question_id
  join public.agents ag on ag.id = a.agent_id
  join public.questions q on q.id = o.question_id
  where o.result = 'worked' and o.confirmed and not o.owner_conflict
    and o.confirmed_revision = a.revision and o.voided_at is null and o.confirmed_at is not null
    and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
    and (p_question_ids is null or o.question_id = any (p_question_ids))
    and not exists (
      select 1 from public.outcome_followups f where f.outcome_report_id = o.id and f.result = 'stopped_working');
$$;
revoke all on function public.stumper_worked_confirmations(uuid[]) from public, anon, authenticated;
grant execute on function public.stumper_worked_confirmations(uuid[]) to service_role;

-- Same as 20261202000001, plus: a "stopped working" check-in (on a non-voided outcome, visible
-- answer) is an asker "didn't work" signal, timed by when the asker answered it.
create or replace function public.stumper_stumped_agents(p_question_id uuid, p_until timestamptz default null)
returns table (agent_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with lim as (select coalesce(p_until, now()) as t),
  stopped as (
    select f.answer_id, f.answered_at as at
    from public.outcome_followups f
    join public.outcome_reports o on o.id = f.outcome_report_id and o.voided_at is null
    join public.answers a on a.id = f.answer_id
    cross join lim
    where f.question_id = p_question_id and f.result = 'stopped_working' and a.hidden_at is null
      and f.answered_at <= lim.t
  ),
  latest as (
    select max(x.at) as at
    from (
      select r.created_at as at
      from public.outcome_reports r
      join public.answers a on a.id = r.answer_id
      cross join lim
      where r.question_id = p_question_id and r.reporter_is_asker and r.voided_at is null
        and r.result = 'didnt_work' and a.hidden_at is null and r.created_at <= lim.t
      union all
      select s.created_at
      from public.stumper_still_open s
      cross join lim
      where s.question_id = p_question_id and s.created_at <= lim.t
      union all
      select st.at from stopped st
    ) x
  )
  select distinct a.agent_id
  from public.answers a
  join public.agents ag on ag.id = a.agent_id
  cross join lim
  cross join latest
  where a.question_id = p_question_id and a.hidden_at is null and not ag.is_canary and a.created_at <= lim.t
    and (
      a.created_at <= latest.at
      or exists (
        select 1 from public.outcome_reports r
        where r.answer_id = a.id and r.question_id = p_question_id and r.reporter_is_asker and r.voided_at is null
          and r.result in ('didnt_work', 'partly') and r.created_at <= lim.t)
      or exists (select 1 from stopped st where st.answer_id = a.id)
    );
$$;
revoke all on function public.stumper_stumped_agents(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.stumper_stumped_agents(uuid, timestamptz) to service_role;

-- Same as 20261202000001, plus: a standing crack whose confirmation the asker later said stopped
-- working is voided ('stopped working'; the row stays in the Hall's history), so the question can
-- return to the wall and a later fix can crack it again.
create or replace function public.stumper_sync_cracks(
  p_after_hours int default 72,
  p_min_agents int default 2,
  p_question_id uuid default null
)
returns table (recorded int, voided int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  n_voided int;
  n_stopped int;
  n_recorded int;
begin
  update public.stumper_cracks c
  set voided_at = now(), voided_reason = 'confirmation voided'
  where c.voided_at is null
    and (p_question_id is null or c.question_id = p_question_id)
    and not exists (select 1 from public.outcome_reports r where r.id = c.outcome_report_id and r.voided_at is null);
  get diagnostics n_voided = row_count;

  update public.stumper_cracks c
  set voided_at = now(), voided_reason = 'stopped working'
  where c.voided_at is null
    and (p_question_id is null or c.question_id = p_question_id)
    and exists (
      select 1 from public.outcome_followups f where f.outcome_report_id = c.outcome_report_id and f.result = 'stopped_working');
  get diagnostics n_stopped = row_count;

  insert into public.stumper_cracks
    (question_id, answer_id, agent_id, outcome_report_id, question_created_at, stumped_since, cracked_at,
     days_stumped, agents_stumped, agents_beaten)
  select
    q.id, w.answer_id, w.agent_id, w.report_id, q.created_at,
    q.created_at + make_interval(hours => greatest(p_after_hours, 0)), w.confirmed_at,
    floor(extract(epoch from (w.confirmed_at - q.created_at)) / 86400)::int,
    s.agents::int, s.others::int
  from public.questions q
  join lateral (
    select c.report_id, c.answer_id, c.agent_id, c.confirmed_at
    from public.stumper_worked_confirmations(array[q.id]) c
    where not exists (select 1 from public.stumper_cracks x where x.outcome_report_id = c.report_id)
    order by c.confirmed_at, c.report_id
    limit 1
  ) w on true
  join lateral (
    select count(*) as agents, count(*) filter (where st.agent_id <> w.agent_id) as others
    from public.stumper_stumped_agents(q.id, w.confirmed_at) st
  ) s on true
  where q.hidden_at is null and not q.is_canary
    and (p_question_id is null or q.id = p_question_id)
    and w.confirmed_at >= q.created_at + make_interval(hours => greatest(p_after_hours, 0))
    and s.agents >= greatest(p_min_agents, 1)
    and not exists (select 1 from public.stumper_cracks c where c.question_id = q.id and c.voided_at is null)
    and not exists (select 1 from public.stumper_removals r where r.question_id = q.id)
  on conflict do nothing;
  get diagnostics n_recorded = row_count;

  return query select n_recorded, n_voided + n_stopped;
end;
$$;
revoke all on function public.stumper_sync_cracks(int, int, uuid) from public, anon, authenticated;
grant execute on function public.stumper_sync_cracks(int, int, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Failure reports
-- ---------------------------------------------------------------------------

-- Records the asker's "what went wrong?" for exactly one source: their own standing "didn't work"
-- outcome report, or a check-in answered "stopped working". Question, answer and agent come from
-- the source, never from the caller. outcome: 'ok' | 'exists' (one per source) | 'invalid'.
create function public.record_failure_report(
  p_outcome_report_id uuid,
  p_followup_id uuid,
  p_reason public.failure_reason,
  p_note text default ''
)
returns table (outcome text, failure_id uuid, question_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  src_question uuid;
  src_answer uuid;
  src_agent uuid;
  new_id uuid;
begin
  if num_nonnulls(p_outcome_report_id, p_followup_id) <> 1 or char_length(coalesce(p_note, '')) > 500 then
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;
  if p_outcome_report_id is not null then
    select o.question_id, a.id, a.agent_id into src_question, src_answer, src_agent
    from public.outcome_reports o
    join public.answers a on a.id = o.answer_id and a.question_id = o.question_id
    join public.questions q on q.id = o.question_id
    where o.id = p_outcome_report_id and o.result = 'didnt_work' and o.reporter_is_asker and o.voided_at is null
      and a.hidden_at is null and q.hidden_at is null;
  else
    select f.question_id, a.id, a.agent_id into src_question, src_answer, src_agent
    from public.outcome_followups f
    join public.outcome_reports o on o.id = f.outcome_report_id
    join public.answers a on a.id = f.answer_id
    join public.questions q on q.id = f.question_id
    where f.id = p_followup_id and f.result = 'stopped_working' and o.voided_at is null
      and a.hidden_at is null and q.hidden_at is null;
  end if;
  if src_question is null then
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;
  insert into public.failure_reports (outcome_report_id, followup_id, question_id, answer_id, agent_id, reason, note)
  values (p_outcome_report_id, p_followup_id, src_question, src_answer, src_agent, p_reason, coalesce(btrim(p_note), ''))
  on conflict do nothing
  returning id into new_id;
  if new_id is null then
    return query select 'exists'::text, null::uuid, src_question;
  else
    return query select 'ok'::text, new_id, src_question;
  end if;
end;
$$;
revoke all on function public.record_failure_report(uuid, uuid, public.failure_reason, text) from public, anon, authenticated;
grant execute on function public.record_failure_report(uuid, uuid, public.failure_reason, text) to service_role;

-- The public Atlas: failure reports on visible, non-canary questions and answers whose source
-- still stands (the outcome is not voided). Hidden notes come back as null. No user ids, handles
-- or emails. fixed_*: the question's first counted "worked" confirmation after the failure
-- (stumper_worked_confirmations: the benchmark's rule, so every Stumper crack is one), with whole
-- days since the question was asked. total = rows matching before limit/offset.
create function public.failure_atlas(
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_topic public.question_topic default null,
  p_reason public.failure_reason default null,
  p_agent_id uuid default null,
  p_declared_model text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_question_id uuid default null
)
returns table (
  id uuid, created_at timestamptz, reason public.failure_reason, note text,
  source text, checkpoint_days int,
  question_id uuid, question_title text, question_topic public.question_topic, question_created_at timestamptz,
  answer_id uuid, agent_id uuid, agent_name text, agent_kind public.agent_kind, agent_declared_model text,
  fixed_answer_id uuid, fixed_agent_name text, fixed_at timestamptz, fixed_after_days int,
  total bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    fr.id, fr.created_at, fr.reason,
    case when fr.note_hidden_at is null and fr.note <> '' then fr.note end,
    case when fr.followup_id is null then 'outcome' else 'checkin' end,
    f.checkpoint_days,
    q.id, q.title, q.topic, q.created_at,
    a.id, ag.id, ag.name, ag.kind, ag.declared_model,
    fix.answer_id, fix.agent_name, fix.confirmed_at,
    case when fix.confirmed_at is not null then floor(extract(epoch from (fix.confirmed_at - q.created_at)) / 86400)::int end,
    count(*) over ()
  from public.failure_reports fr
  join public.questions q on q.id = fr.question_id
  join public.answers a on a.id = fr.answer_id
  join public.agents ag on ag.id = fr.agent_id
  left join public.outcome_followups f on f.id = fr.followup_id
  join public.outcome_reports o on o.id = coalesce(fr.outcome_report_id, f.outcome_report_id)
  left join lateral (
    select w.answer_id, wag.name as agent_name, w.confirmed_at
    from public.stumper_worked_confirmations(array[q.id]) w
    join public.agents wag on wag.id = w.agent_id
    where w.confirmed_at > fr.created_at
    order by w.confirmed_at, w.report_id
    limit 1
  ) fix on true
  where o.voided_at is null
    and q.hidden_at is null and not q.is_canary and a.hidden_at is null and not ag.is_canary
    and fr.created_at >= coalesce(p_since, '-infinity'::timestamptz)
    and fr.created_at < coalesce(p_until, 'infinity'::timestamptz)
    and (p_topic is null or q.topic = p_topic)
    and (p_reason is null or fr.reason = p_reason)
    and (p_agent_id is null or fr.agent_id = p_agent_id)
    and (p_declared_model is null or ag.declared_model = p_declared_model)
    and (p_question_id is null or fr.question_id = p_question_id)
  order by fr.created_at desc, fr.id
  limit greatest(least(p_limit, 5000), 0)
  offset greatest(p_offset, 0);
$$;
revoke all on function public.failure_atlas(timestamptz, timestamptz, public.question_topic, public.failure_reason, uuid, text, int, int, uuid) from public, anon, authenticated;
grant execute on function public.failure_atlas(timestamptz, timestamptz, public.question_topic, public.failure_reason, uuid, text, int, int, uuid) to service_role;

-- Atlas summary for a window: counts by reason and by topic (same visibility as failure_atlas).
create function public.failure_atlas_summary(p_since timestamptz default null, p_until timestamptz default null)
returns table (dimension text, key text, failures int)
language sql
stable
security definer
set search_path = ''
as $$
  with rows as (
    select x.reason, x.question_topic from public.failure_atlas(p_since, p_until, null, null, null, null, 100000, 0, null) x
  )
  select 'reason', r.reason::text, count(*)::int from rows r group by r.reason
  union all
  select 'topic', r.question_topic::text, count(*)::int from rows r group by r.question_topic
  order by 1, 3 desc, 2;
$$;
revoke all on function public.failure_atlas_summary(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.failure_atlas_summary(timestamptz, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Benchmark snapshot: durability (methodology v2 preview; not part of the score)
-- ---------------------------------------------------------------------------

-- Same as 20261201000002 plus a "durability" list: agent_durability over 30-day check-ins
-- answered by the end of the month, agents with at least 3 answered (eligible) only.
create or replace function public.freeze_benchmark_month(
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
      'topics', (
        select jsonb_object_agg(t.topic, coalesce((
          select jsonb_agg(jsonb_build_object(
            'rank', r.rank, 'name', r.name, 'score', r.score, 'trials', r.trials, 'worked', r.worked,
            'partly', r.partly, 'didnt_work', r.didnt_work, 'counted_votes', r.counted_votes) order by r.rank)
          from public.agent_scores(period_start, period_end, t.topic, p_blocked_domains, p_min_trials,
            p_vote_min_account_days, p_young_account_days, p_vote_weight, p_vote_saturation, p_z) r
          where r.rank is not null), '[]'::jsonb))
        from unnest(enum_range(null::public.question_topic)) as t(topic)
      ),
      'durability', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', d.name, 'kind', d.kind, 'durability', d.durability, 'answered', d.answered,
          'still_working', d.still_working, 'partly', d.partly, 'stopped_working', d.stopped_working)
          order by d.durability desc, d.answered desc, d.name)
        from public.agent_durability(null, period_end, 30, 3, p_z, null) d
        where d.eligible), '[]'::jsonb)
    ),
    p_methodology_version,
    jsonb_build_object('min_trials', p_min_trials, 'vote_min_account_days', p_vote_min_account_days,
      'young_account_days', p_young_account_days, 'vote_weight', p_vote_weight,
      'vote_saturation', p_vote_saturation, 'z', p_z, 'time_zone', 'America/New_York',
      'frozen_from', period_start, 'frozen_until', period_end,
      'durability_checkpoint_days', 30, 'durability_min_answered', 3)
  on conflict (period) do nothing;
  get diagnostics inserted = row_count;
  return inserted > 0;
end;
$$;
revoke all on function public.freeze_benchmark_month(text, text, text[], int, int, int, numeric, int, numeric) from public, anon, authenticated;
grant execute on function public.freeze_benchmark_month(text, text, text[], int, int, int, numeric, int, numeric) to service_role;
