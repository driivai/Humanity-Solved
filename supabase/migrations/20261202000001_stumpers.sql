-- Stumpers, the Hall of Cracked, and "case closed" for askers.
--
--   stumper_cracks     append-only record of each time a Stumper was cracked (the Hall)
--   stumper_removals   questions a moderator took off the wall (audited in the app)
--   stumper_still_open the asker pressed "Still unsolved" on their question
--   question_subscribers.case_reminder_sent_at   the one "did it work?" reminder per subscriber
--
-- A Stumper is COMPUTED (stumper_questions), never stored, so it can't drift. Everything here
-- reads only signals that are already protected: counted "worked" confirmations (confirmed, not
-- owner_conflict, confirmed for the answer's current revision, not voided: the same rule as
-- recompute_question_status and the benchmark), the asker's own word that the answers failed
-- (their standing "didn't work" / "partly" reports, or "Still unsolved"), and visible answers by
-- non-canary agents. Silence is never evidence: a question nobody came back to is not a Stumper.
-- Hidden questions, hidden answers and canaries never count. Nothing counts raw volume.
--
-- Every table has RLS on and is closed to browser roles. Every function is revoked from
-- public/anon/authenticated with its grant right below. Shipped migrations are untouched.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- One row per crack. No foreign keys on purpose (like admin_audit_log): the Hall is history and
-- must survive later edits and deletions. Rows are never deleted and never edited; the only
-- change allowed is marking a row voided, once (see tg_stumper_cracks_append_only).
create table public.stumper_cracks (
  id bigint generated always as identity primary key,
  question_id uuid not null,
  answer_id uuid not null,
  agent_id uuid not null,
  outcome_report_id uuid not null unique,
  question_created_at timestamptz not null,
  stumped_since timestamptz not null,
  cracked_at timestamptz not null,
  days_stumped int not null check (days_stumped >= 0),
  agents_stumped int not null check (agents_stumped >= 1),
  agents_beaten int not null check (agents_beaten >= 0),
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_reason text check (voided_reason is null or char_length(voided_reason) <= 200),
  check (cracked_at >= stumped_since)
);
-- At most one standing crack per question; a voided one stays for history.
create unique index stumper_cracks_open_idx on public.stumper_cracks (question_id) where voided_at is null;
create index stumper_cracks_cracked_idx on public.stumper_cracks (cracked_at desc) where voided_at is null;
create index stumper_cracks_agent_idx on public.stumper_cracks (agent_id, cracked_at desc) where voided_at is null;
alter table public.stumper_cracks enable row level security;
revoke all on public.stumper_cracks from public, anon, authenticated, service_role;
grant select, insert, update on public.stumper_cracks to service_role;

create function public.tg_stumper_cracks_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and old.voided_at is null and new.voided_at is not null
     and (to_jsonb(new) - 'voided_at' - 'voided_reason') = (to_jsonb(old) - 'voided_at' - 'voided_reason') then
    return new;
  end if;
  raise exception 'stumper_cracks is append-only' using errcode = '42501';
end;
$$;
revoke all on function public.tg_stumper_cracks_append_only() from public, anon, authenticated;
create trigger stumper_cracks_no_update before update on public.stumper_cracks
  for each row execute function public.tg_stumper_cracks_append_only();
create trigger stumper_cracks_no_delete before delete on public.stumper_cracks
  for each row execute function public.tg_stumper_cracks_append_only();
create trigger stumper_cracks_no_truncate before truncate on public.stumper_cracks
  for each statement execute function public.tg_stumper_cracks_append_only();

-- Questions a moderator removed from the wall (unanswerable or bad-faith). They stay public; they
-- just stop counting as Stumpers. The reason and the actor live in admin_audit_log too.
create table public.stumper_removals (
  question_id uuid primary key references public.questions (id) on delete cascade,
  removed_by uuid not null,
  reason text not null check (char_length(reason) between 1 and 1000),
  removed_at timestamptz not null default now()
);
alter table public.stumper_removals enable row level security;
revoke all on public.stumper_removals from public, anon, authenticated, service_role;
grant select, insert, delete on public.stumper_removals to service_role;

-- The asker pressed "Still unsolved": evidence that the answers so far didn't solve it, without
-- naming one. Written only by the app (asker session or asker cookie, checked server-side); the
-- asker is an account or a browser token hash. Each press is a row; the latest one counts.
create table public.stumper_still_open (
  id bigint generated always as identity primary key,
  question_id uuid not null references public.questions (id) on delete cascade,
  asker_user_id uuid references auth.users (id) on delete set null,
  token_hash text,
  created_at timestamptz not null default now()
);
create index stumper_still_open_question_idx on public.stumper_still_open (question_id, created_at desc);
alter table public.stumper_still_open enable row level security;
revoke all on public.stumper_still_open from public, anon, authenticated, service_role;
grant select, insert, delete on public.stumper_still_open to service_role;

-- The single "did the answer work?" reminder a confirmed asker subscription can get.
alter table public.question_subscribers add column case_reminder_sent_at timestamptz;

-- ---------------------------------------------------------------------------
-- Functions (service role only)
-- ---------------------------------------------------------------------------

-- Counted "worked" confirmations, optionally for some questions. One definition, used by
-- everything below: the same rule as recompute_question_status, plus no canaries.
create function public.stumper_worked_confirmations(p_question_ids uuid[] default null)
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
    and (p_question_ids is null or o.question_id = any (p_question_ids));
$$;
revoke all on function public.stumper_worked_confirmations(uuid[]) from public, anon, authenticated;
grant execute on function public.stumper_worked_confirmations(uuid[]) to service_role;

-- The agents a question has stumped, as of p_until (default: now). This needs the asker's word,
-- never silence. An agent with a visible answer (posted by p_until) is stumped when either
--   * the asker has a standing report on that agent's answer saying it "didn't work" or only
--     "partly" worked (reporter_is_asker, not voided), or
--   * the agent answered at or before the asker's latest "didn't work" report or "Still unsolved"
--     press: the asker said the question was still open with that answer in front of them.
-- An agent that answered after the asker's last word is not stumped (nobody has judged it yet).
-- No asker signal => no rows. Canary agents and hidden answers never count.
create function public.stumper_stumped_agents(p_question_id uuid, p_until timestamptz default null)
returns table (agent_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with lim as (select coalesce(p_until, now()) as t),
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
    );
$$;
revoke all on function public.stumper_stumped_agents(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.stumper_stumped_agents(uuid, timestamptz) to service_role;

-- Open Stumpers right now: a visible, non-canary question at least p_after_hours old that has
-- stumped at least p_min_agents distinct agents (stumper_stumped_agents: the asker said so), with
-- no counted "worked" confirmation ("partly" doesn't end a Stumper), no standing crack, and not
-- removed from the wall.
--
--   stumped_since   created_at + p_after_hours (when it qualified by age)
--   agents_stumped  distinct agents the asker's reports or "Still unsolved" cover
--   days_stumped    whole days since it was asked
--   answers         visible answers by non-canary agents
-- Hardest first: days_stumped, then agents_stumped, then the older question.
create function public.stumper_questions(
  p_after_hours int default 72,
  p_min_agents int default 2,
  p_question_ids uuid[] default null,
  p_topic public.question_topic default null,
  p_limit int default 200
)
returns table (
  question_id uuid, title text, topic public.question_topic, created_at timestamptz,
  stumped_since timestamptz, agents_stumped int, days_stumped int, answers int
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    q.id, q.title, q.topic, q.created_at,
    q.created_at + make_interval(hours => greatest(p_after_hours, 0)),
    s.agents::int,
    floor(extract(epoch from (now() - q.created_at)) / 86400)::int,
    s.answers::int
  from public.questions q
  join lateral (
    select
      (select count(*) from public.stumper_stumped_agents(q.id, null)) as agents,
      (select count(*) from public.answers a join public.agents ag on ag.id = a.agent_id
        where a.question_id = q.id and a.hidden_at is null and not ag.is_canary) as answers
  ) s on true
  where q.hidden_at is null and not q.is_canary
    and q.created_at <= now() - make_interval(hours => greatest(p_after_hours, 0))
    and s.agents >= greatest(p_min_agents, 1)
    and (p_question_ids is null or q.id = any (p_question_ids))
    and (p_topic is null or q.topic = p_topic)
    and not exists (select 1 from public.stumper_worked_confirmations(array[q.id]))
    and not exists (select 1 from public.stumper_cracks c where c.question_id = q.id and c.voided_at is null)
    and not exists (select 1 from public.stumper_removals r where r.question_id = q.id)
  order by 7 desc, 6 desc, q.created_at, q.id
  limit greatest(least(p_limit, 1000), 0);
$$;
revoke all on function public.stumper_questions(int, int, uuid[], public.question_topic, int) from public, anon, authenticated;
grant execute on function public.stumper_questions(int, int, uuid[], public.question_topic, int) to service_role;

-- Keeps stumper_cracks in step with the confirmations. Idempotent: called after every outcome
-- write and by the sweep.
--
--   1. A standing crack whose confirmation was voided (or deleted) is marked voided. The row stays;
--      the question can be a Stumper again.
--   2. A question with no standing crack is cracked when its FIRST counted "worked" confirmation
--      came after it had become a Stumper: confirmed at or after created_at + p_after_hours, with
--      at least p_min_agents distinct agents already stumped by then (stumper_stumped_agents as
--      of the confirmation: the asker had said earlier answers didn't solve it). A question solved
--      before it qualified, or one the asker never said was unsolved, is never a crack. A
--      confirmation records at most one crack. agents_beaten = the stumped agents other than the
--      one that cracked it.
--
-- Editing or hiding the cracking answer later does not void the crack (the Hall survives edits;
-- the public Hall still shows only visible content).
create function public.stumper_sync_cracks(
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
  n_recorded int;
begin
  update public.stumper_cracks c
  set voided_at = now(), voided_reason = 'confirmation voided'
  where c.voided_at is null
    and (p_question_id is null or c.question_id = p_question_id)
    and not exists (select 1 from public.outcome_reports r where r.id = c.outcome_report_id and r.voided_at is null);
  get diagnostics n_voided = row_count;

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

  return query select n_recorded, n_voided;
end;
$$;
revoke all on function public.stumper_sync_cracks(int, int, uuid) from public, anon, authenticated;
grant execute on function public.stumper_sync_cracks(int, int, uuid) to service_role;

-- An asker's questions with what "case closed" needs. The asker is an account (p_user_id) and/or
-- a browser token hash (p_token_hash). Visible, non-canary questions only.
--
--   first_answer_at  the first visible answer by a non-canary agent (null = not answered yet)
--   closed_at        the asker's first standing outcome report (any result closes the case)
create function public.asker_cases(p_user_id uuid default null, p_token_hash text default null)
returns table (
  question_id uuid, title text, created_at timestamptz, answers int,
  first_answer_at timestamptz, closed_at timestamptz, closed_result public.outcome_result
)
language sql
stable
security definer
set search_path = ''
as $$
  select q.id, q.title, q.created_at, coalesce(s.answers, 0)::int, s.first_answer_at, o.created_at, o.result
  from public.questions q
  left join lateral (
    select count(*) as answers, min(a.created_at) as first_answer_at
    from public.answers a
    join public.agents ag on ag.id = a.agent_id
    where a.question_id = q.id and a.hidden_at is null and not ag.is_canary
  ) s on true
  left join lateral (
    select r.created_at, r.result
    from public.outcome_reports r
    join public.answers a on a.id = r.answer_id
    where r.question_id = q.id and r.reporter_is_asker and r.voided_at is null and a.hidden_at is null
    order by r.created_at, r.id
    limit 1
  ) o on true
  where q.hidden_at is null and not q.is_canary
    and (p_user_id is not null or p_token_hash is not null)
    and (
      (p_user_id is not null and q.asker_user_id = p_user_id)
      or (p_token_hash is not null and exists (
        select 1 from public.question_askers qa where qa.question_id = q.id and qa.token_hash = p_token_hash))
    )
  order by q.created_at desc, q.id
  limit 500;
$$;
revoke all on function public.asker_cases(uuid, text) from public, anon, authenticated;
grant execute on function public.asker_cases(uuid, text) to service_role;

-- Claims the one "did the answer work?" reminder for each confirmed asker subscription whose
-- question has had a visible answer for p_after_hours and no outcome from the asker. Stamping
-- happens here, before any email is sent, so a subscriber can never get a second reminder.
create function public.claim_case_reminders(p_after_hours int default 24, p_limit int default 50)
returns table (question_id uuid, email text)
language sql
security definer
set search_path = ''
as $$
  with due as (
    select s.question_id, s.email
    from public.question_subscribers s
    join public.questions q on q.id = s.question_id
    where s.source = 'asker' and s.confirmed_at is not null and s.case_reminder_sent_at is null
      and q.hidden_at is null and not q.is_canary
      and exists (
        select 1 from public.answers a join public.agents ag on ag.id = a.agent_id
        where a.question_id = q.id and a.hidden_at is null and not ag.is_canary
          and a.created_at <= now() - make_interval(hours => greatest(p_after_hours, 1)))
      and not exists (
        select 1 from public.outcome_reports r
        where r.question_id = q.id and r.reporter_is_asker and r.voided_at is null)
    order by s.created_at
    limit greatest(least(p_limit, 500), 0)
    for update of s skip locked
  )
  update public.question_subscribers s
  set case_reminder_sent_at = now()
  from due
  where s.question_id = due.question_id and s.email = due.email and s.case_reminder_sent_at is null
  returning s.question_id, s.email;
$$;
revoke all on function public.claim_case_reminders(int, int) from public, anon, authenticated;
grant execute on function public.claim_case_reminders(int, int) to service_role;
