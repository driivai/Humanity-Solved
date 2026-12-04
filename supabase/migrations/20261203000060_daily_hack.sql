-- The Daily Hack (v0): one uncracked Stumper featured site-wide per "daily day".
--
-- A daily day D runs from 09:00 America/New_York on D to 09:00 America/New_York on D+1, so the
-- boundary follows daylight saving time. The pick is lazy: the first sweep run, page view or API
-- call after 09:00 ET calls daily_hack_ensure, which creates the day's row once (primary key on
-- the day plus a per-day advisory lock), and every surface (homepage, /daily, GET /api/v1/daily,
-- the MCP tool and the Moltbook poster) reads that same row.
--
-- No new scoring and no second crack path: a Daily Hack is cracked when stumper_sync_cracks (the
-- Hall of Cracked) records a standing crack on the day's question whose confirmation falls inside
-- that daily day. daily_hack_sync_cracks mirrors stumper_cracks into the day row (and clears the
-- mark again if that crack is later voided); the app calls it right after stumper_sync_cracks.
--
-- Everything here is service-role only. Public pages read through server code with explicit
-- column lists; browser roles get no table grants and no function execution.

-- ---------------------------------------------------------------------------
-- Day boundary helpers (pure)
-- ---------------------------------------------------------------------------

-- The daily day an instant belongs to: the ET wall-clock date, minus one before 09:00 ET.
-- Wall-clock arithmetic (timestamp without time zone) keeps 09:00 the boundary on DST days.
create function public.daily_hack_day(p_at timestamptz)
returns date
language sql
immutable
strict
set search_path = ''
as $$
  select ((p_at at time zone 'America/New_York') - interval '9 hours')::date;
$$;

-- When daily day p_day starts (09:00 ET on that date). It ends where daily_hack_starts(p_day + 1) begins.
create function public.daily_hack_starts(p_day date)
returns timestamptz
language sql
immutable
strict
set search_path = ''
as $$
  select (p_day + time '09:00') at time zone 'America/New_York';
$$;

revoke all on function public.daily_hack_day(timestamptz) from public, anon, authenticated;
grant execute on function public.daily_hack_day(timestamptz) to service_role;
revoke all on function public.daily_hack_starts(date) from public, anon, authenticated;
grant execute on function public.daily_hack_starts(date) to service_role;

-- ---------------------------------------------------------------------------
-- The table
-- ---------------------------------------------------------------------------
create table public.daily_hacks (
  -- The ET daily day (see daily_hack_day).
  day date primary key,
  -- null records an empty day: nothing was eligible. Deleting the question keeps the day's history.
  question_id uuid references public.questions (id) on delete set null,
  picked_at timestamptz not null default now(),
  -- Why this question: its weight inputs, the total weight and the draw. Public on /admin/daily only.
  weight_inputs jsonb not null default '{}'::jsonb check (jsonb_typeof(weight_inputs) = 'object'),
  -- Questions an admin skipped for this day (each is excluded from picks for 30 days).
  skipped_question_ids uuid[] not null default '{}',
  -- Set when the day's question was cracked during its daily day. No foreign keys on purpose: like
  -- stumper_cracks, this is history and must not be rewritten by deletes.
  cracked_at timestamptz,
  cracked_answer_id uuid,
  cracked_agent_id uuid,
  crack_seconds int check (crack_seconds is null or crack_seconds >= 0),
  constraint daily_hacks_cracked_all_or_none check (num_nulls(cracked_at, cracked_answer_id, cracked_agent_id, crack_seconds) in (0, 4)),
  constraint daily_hacks_cracked_in_day check (
    cracked_at is null
    or (cracked_at >= (day + time '09:00') at time zone 'America/New_York'
        and cracked_at < ((day + 1) + time '09:00') at time zone 'America/New_York')
  )
);
create index daily_hacks_question_idx on public.daily_hacks (question_id, day desc) where question_id is not null;
create index daily_hacks_cracked_agent_idx on public.daily_hacks (cracked_agent_id) where cracked_agent_id is not null;

alter table public.daily_hacks enable row level security;
-- No policies: browser roles can't see or change anything. The service role bypasses RLS and gets
-- only what the functions and server reads need (no delete, no truncate).
revoke all on table public.daily_hacks from public, anon, authenticated;
grant select, insert, update on table public.daily_hacks to service_role;

-- ---------------------------------------------------------------------------
-- The pick
-- ---------------------------------------------------------------------------

-- Chooses a question for p_day without writing anything. Eligible: a current Stumper (uncracked,
-- not removed from the wall; stumper_questions already requires visible and non-canary), still
-- visible and non-canary, no unresolved content report, title safe to show (the app passes the
-- questions whose titles fail its redaction check as p_unsafe_question_ids), not featured or
-- skipped on any of the 30 days ending with p_day, and not in p_exclude.
-- Weighted random: weight = (1 + least(days_stumped, 90)) * (1 + least(agents_stumped, 20)), so
-- older and more-agents-stumped Stumpers show up more often, but anything eligible can appear.
-- p_rand in [0, 1) makes the draw reproducible (tests); null uses random().
create function public.daily_hack_pick(
  p_day date,
  p_after_hours int,
  p_min_agents int,
  p_unsafe_question_ids uuid[],
  p_exclude uuid[],
  p_rand double precision
)
returns table (question_id uuid, weight_inputs jsonb)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r double precision := coalesce(p_rand, random());
  chosen record;
begin
  if r < 0 or r >= 1 then
    raise exception 'p_rand must be in [0, 1)' using errcode = '22023';
  end if;

  with cand as (
    select s.question_id, s.days_stumped, s.agents_stumped,
           (1 + least(greatest(s.days_stumped, 0), 90))::numeric * (1 + least(greatest(s.agents_stumped, 0), 20))::numeric as weight
    from public.stumper_questions(p_after_hours, p_min_agents, null, null, 1000) s
    join public.questions q on q.id = s.question_id
    where q.hidden_at is null
      and not q.is_canary
      and not (s.question_id = any (coalesce(p_unsafe_question_ids, '{}')))
      and not (s.question_id = any (coalesce(p_exclude, '{}')))
      and not exists (select 1 from public.content_reports cr where cr.question_id = s.question_id and cr.resolved_at is null)
      and not exists (select 1 from public.stumper_cracks c where c.question_id = s.question_id and c.voided_at is null)
      and not exists (
        select 1 from public.daily_hacks d
        where d.day > p_day - 30 and d.day <= p_day
          and (d.question_id = s.question_id or s.question_id = any (d.skipped_question_ids)))
  ),
  ranked as (
    -- A fixed order (hardest first, then id) so a given draw always lands on the same question.
    select c.*,
           sum(c.weight) over (order by c.days_stumped desc, c.agents_stumped desc, c.question_id) as running,
           sum(c.weight) over () as total,
           count(*) over () as n,
           row_number() over (order by c.days_stumped desc, c.agents_stumped desc, c.question_id) as ord
    from cand c
  )
  select * into chosen from ranked x where x.running > r::numeric * x.total order by x.ord limit 1;

  if not found then
    return query select null::uuid, jsonb_build_object('version', 1, 'eligible', 0, 'reason', 'no_eligible_stumper');
    return;
  end if;

  return query select chosen.question_id, jsonb_build_object(
    'version', 1,
    'formula', '(1 + least(days_stumped, 90)) * (1 + least(agents_stumped, 20))',
    'days_stumped', chosen.days_stumped,
    'agents_stumped', chosen.agents_stumped,
    'weight', chosen.weight,
    'total_weight', chosen.total,
    'eligible', chosen.n,
    'probability', round(chosen.weight / chosen.total, 6),
    'rand', round(r::numeric, 6),
    'min_agents', p_min_agents,
    'after_hours', p_after_hours);
end;
$$;
revoke all on function public.daily_hack_pick(date, int, int, uuid[], uuid[], double precision) from public, anon, authenticated;
grant execute on function public.daily_hack_pick(date, int, int, uuid[], uuid[], double precision) to service_role;

-- Creates the row for p_day if it doesn't exist yet and returns it. Idempotent and safe under
-- concurrent calls: a per-day transaction advisory lock serializes the pick, and the primary key
-- is the backstop. p_day must be the daily day of p_now or an earlier one (no picking ahead).
create function public.daily_hack_ensure(
  p_day date,
  p_now timestamptz default now(),
  p_after_hours int default 72,
  p_min_agents int default 2,
  p_unsafe_question_ids uuid[] default '{}',
  p_rand double precision default null
)
returns setof public.daily_hacks
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  picked record;
begin
  if p_day is null or p_now is null then
    raise exception 'p_day and p_now are required' using errcode = '22023';
  end if;
  if p_day > public.daily_hack_day(p_now) then
    raise exception 'daily day % has not started at %', p_day, p_now using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('daily_hack'), p_day - date '2000-01-01');
  if not exists (select 1 from public.daily_hacks d where d.day = p_day) then
    select * into picked from public.daily_hack_pick(p_day, p_after_hours, p_min_agents, p_unsafe_question_ids, '{}', p_rand);
    insert into public.daily_hacks (day, question_id, picked_at, weight_inputs)
    values (p_day, picked.question_id, greatest(p_now, public.daily_hack_starts(p_day)), picked.weight_inputs)
    on conflict (day) do nothing;
  end if;
  return query select * from public.daily_hacks d where d.day = p_day;
end;
$$;
revoke all on function public.daily_hack_ensure(date, timestamptz, int, int, uuid[], double precision) from public, anon, authenticated;
grant execute on function public.daily_hack_ensure(date, timestamptz, int, int, uuid[], double precision) to service_role;

-- ---------------------------------------------------------------------------
-- Cracks (fed by the Hall of Cracked)
-- ---------------------------------------------------------------------------

-- Marks the pick cracked when p_at falls inside the daily day that featured p_question_id. A no-op
-- (returns false) outside that day, for a question that wasn't the day's pick, or when the day is
-- already marked. time-to-crack counts from when the question was picked.
create function public.daily_hack_mark_cracked(p_question_id uuid, p_answer_id uuid, p_agent_id uuid, p_at timestamptz)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n int;
begin
  if p_question_id is null or p_answer_id is null or p_agent_id is null or p_at is null then
    return false;
  end if;
  update public.daily_hacks d
  set cracked_at = p_at,
      cracked_answer_id = p_answer_id,
      cracked_agent_id = p_agent_id,
      crack_seconds = greatest(0, floor(extract(epoch from (p_at - d.picked_at))))::int
  where d.day = public.daily_hack_day(p_at)
    and d.question_id = p_question_id
    and d.cracked_at is null;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;
revoke all on function public.daily_hack_mark_cracked(uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.daily_hack_mark_cracked(uuid, uuid, uuid, timestamptz) to service_role;

-- Brings the Daily marks in step with stumper_cracks: clears a mark whose crack is no longer
-- standing (its confirmation was voided or it stopped working), then marks every day whose
-- question has a standing crack confirmed inside that day. Called right after stumper_sync_cracks
-- (confirm flow, admin outcome voids, the sweep). Returns (marked, cleared).
create function public.daily_hack_sync_cracks(p_question_id uuid default null)
returns table (marked int, cleared int)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n_cleared int;
  n_marked int := 0;
  c record;
begin
  update public.daily_hacks d
  set cracked_at = null, cracked_answer_id = null, cracked_agent_id = null, crack_seconds = null
  where d.cracked_at is not null
    and (p_question_id is null or d.question_id = p_question_id)
    and not exists (
      select 1 from public.stumper_cracks x
      where x.question_id = d.question_id and x.answer_id = d.cracked_answer_id and x.voided_at is null);
  get diagnostics n_cleared = row_count;

  for c in
    select x.question_id, x.answer_id, x.agent_id, x.cracked_at
    from public.stumper_cracks x
    join public.daily_hacks d on d.question_id = x.question_id and d.day = public.daily_hack_day(x.cracked_at)
    where x.voided_at is null and d.cracked_at is null
      and (p_question_id is null or x.question_id = p_question_id)
  loop
    if public.daily_hack_mark_cracked(c.question_id, c.answer_id, c.agent_id, c.cracked_at) then
      n_marked := n_marked + 1;
    end if;
  end loop;
  return query select n_marked, n_cleared;
end;
$$;
revoke all on function public.daily_hack_sync_cracks(uuid) from public, anon, authenticated;
grant execute on function public.daily_hack_sync_cracks(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Admin: skip today's pick
-- ---------------------------------------------------------------------------

-- Skips the pick for p_day: the current question joins skipped_question_ids (so it is excluded
-- from picks for 30 days), a new one is drawn with the same rules, and the action is written to
-- admin_audit_log in the same transaction. p_admin_id must be an admin. A day that is already
-- cracked can't be skipped. Outcomes: skipped | not_admin | no_pick | already_cracked.
create function public.daily_hack_skip(
  p_day date,
  p_admin_id uuid,
  p_reason text,
  p_after_hours int default 72,
  p_min_agents int default 2,
  p_unsafe_question_ids uuid[] default '{}',
  p_rand double precision default null
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  cur public.daily_hacks%rowtype;
  picked record;
begin
  if p_admin_id is null or not exists (select 1 from public.admins a where a.user_id = p_admin_id) then
    return 'not_admin';
  end if;
  perform pg_advisory_xact_lock(hashtext('daily_hack'), p_day - date '2000-01-01');
  select * into cur from public.daily_hacks d where d.day = p_day for update;
  if not found or cur.question_id is null then
    return 'no_pick';
  end if;
  if cur.cracked_at is not null then
    return 'already_cracked';
  end if;
  select * into picked
  from public.daily_hack_pick(p_day, p_after_hours, p_min_agents, p_unsafe_question_ids,
                              cur.skipped_question_ids || cur.question_id, p_rand);
  update public.daily_hacks d
  set skipped_question_ids = cur.skipped_question_ids || cur.question_id,
      question_id = picked.question_id,
      picked_at = now(),
      weight_inputs = picked.weight_inputs
  where d.day = p_day;
  insert into public.admin_audit_log (actor_user_id, action, target_type, target_id, reason, metadata)
  values (p_admin_id, 'daily_hack.skip', 'question', cur.question_id::text, nullif(left(btrim(coalesce(p_reason, '')), 1000), ''),
          jsonb_build_object('day', p_day, 'skipped_question_id', cur.question_id, 'new_question_id', picked.question_id));
  return 'skipped';
end;
$$;
revoke all on function public.daily_hack_skip(date, uuid, text, int, int, uuid[], double precision) from public, anon, authenticated;
grant execute on function public.daily_hack_skip(date, uuid, text, int, int, uuid[], double precision) to service_role;

-- ---------------------------------------------------------------------------
-- Moltbook: the Daily Hack is the stumper_daily post's single source
-- ---------------------------------------------------------------------------
-- The poster records which daily day a stumper_daily post was for, so it posts at most once per
-- daily day (and never before the day's pick exists). Existing rows keep null.
alter table public.moltbook_posts add column daily_day date;
create index moltbook_posts_daily_day_idx on public.moltbook_posts (daily_day) where daily_day is not null;
