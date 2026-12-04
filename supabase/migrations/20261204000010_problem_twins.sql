-- Problem Twins, PR 1: people connect through results, not follows.
--
--   profiles.findable_by_twins   opt-in (default off): "Let people with the same problem find me"
--   update_profile_settings()    same settings function, one more optional argument for the opt-in
--   questions.pii_redacted       set (and kept) once redaction removed personal information from the
--                                question's title, body or the asker's follow-ups; such questions
--                                never show a twins list
--   question_env_tags            optional asker-stated "Your setup" tags (at most 5 per question);
--                                shown on the question, NOT used for matching in this PR
--   answer_twin_tallies()        anonymous proof per answer ("Worked for N of M people", 30-day hold)
--   question_twins_allowed()     is a twins list possible for this question at all?
--   question_twins()             the twins list for one member on one question, with every rule
--                                (opt-in both ways, sensitive topics, redaction, suspended/deleted
--                                accounts, age gate, limit) enforced inside the function
--
-- Matching reuses what exists. A twin is a person whose outcome report is confirmed and counts by
-- the existing rules (confirmed, not owner_conflict, not voided; for proof numbers also confirmed
-- for the answer's current revision). Durability comes from the existing outcome_followups.
-- Only "exact" twins are possible with today's data: questions have no duplicate link (the
-- 'duplicate' report reason marks a duplicate *answer* for moderation and names no other
-- question), and an answer belongs to exactly one question, so "the same answer id" on another
-- question cannot happen. Inside one question, a twin who confirmed the same answer as the viewer
-- is labelled 'same_fix'; anyone else there is 'same_question'. No embeddings, no similarity.
--
-- Private by default: the new column and table are not readable by browser roles, every new
-- function is revoked from public/anon/authenticated and granted to service_role only. Shipped
-- migrations are untouched. Not applied to production until reviewed.

-- ---------------------------------------------------------------------------
-- Opt-in setting (server-only column: browser roles keep their explicit column list on profiles)
-- ---------------------------------------------------------------------------
alter table public.profiles add column findable_by_twins boolean not null default false;

-- Same function as 20261203000050 plus p_findable_by_twins (null = leave as is). The old signature
-- is dropped so there is one settings function; callers that omit the new argument still match.
drop function public.update_profile_settings(uuid, text[], boolean, boolean, boolean, boolean);
create function public.update_profile_settings(
  p_user_id uuid,
  p_topics text[],
  p_notify_answers boolean,
  p_notify_checkins boolean,
  p_notify_digest boolean,
  p_show_agents boolean,
  p_findable_by_twins boolean default null
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.profiles p set
    topics = coalesce((select array_agg(distinct t order by t) from unnest(p_topics) t), case when p_topics is null then p.topics else '{}' end),
    notify_answers = coalesce(p_notify_answers, p.notify_answers),
    notify_checkins = coalesce(p_notify_checkins, p.notify_checkins),
    notify_digest = coalesce(p_notify_digest, p.notify_digest),
    show_agents = coalesce(p_show_agents, p.show_agents),
    findable_by_twins = coalesce(p_findable_by_twins, p.findable_by_twins)
  where p.id = p_user_id;
  return found;
end;
$$;
revoke all on function public.update_profile_settings(uuid, text[], boolean, boolean, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.update_profile_settings(uuid, text[], boolean, boolean, boolean, boolean, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- PII redaction flag on questions (server-only column; browser roles have a column list)
-- ---------------------------------------------------------------------------
alter table public.questions add column pii_redacted boolean not null default false;

-- The tags src/lib/redact.ts (and the moderator's manual "[personal info removed]") put in place of
-- what they removed, also in their URL-encoded form inside links.
create function public.has_redaction_tag(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_text, '') ~ '(\[|%5B)(email|phone|card number|ID number|bank account|IP|secret|personal info)( |%20)removed(\]|%5D)';
$$;
revoke all on function public.has_redaction_tag(text) from public, anon, authenticated;
grant execute on function public.has_redaction_tag(text) to service_role;

-- Sticky: once set, a later edit can't clear it (a moderator's "Redact & restore" sets it too).
create function public.tg_question_pii_flag()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.pii_redacted := new.pii_redacted
    or (tg_op = 'UPDATE' and old.pii_redacted)
    or public.has_redaction_tag(new.title)
    or public.has_redaction_tag(new.body);
  return new;
end;
$$;
revoke all on function public.tg_question_pii_flag() from public, anon, authenticated;
create trigger questions_pii_flag before insert or update of title, body, pii_redacted on public.questions
  for each row execute function public.tg_question_pii_flag();

-- The asker's follow-ups are part of the question thread.
create function public.tg_followup_pii_flag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.has_redaction_tag(new.body) then
    update public.questions set pii_redacted = true where id = new.question_id and not pii_redacted;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_followup_pii_flag() from public, anon, authenticated;
create trigger question_followups_pii_flag after insert or update of body on public.question_followups
  for each row execute function public.tg_followup_pii_flag();

-- Backfill from what is already stored.
update public.questions q set pii_redacted = true
where not q.pii_redacted and (
  public.has_redaction_tag(q.title) or public.has_redaction_tag(q.body)
  or exists (select 1 from public.question_followups f where f.question_id = q.id and public.has_redaction_tag(f.body))
);

-- ---------------------------------------------------------------------------
-- "Your setup": optional asker-stated environment tags
-- ---------------------------------------------------------------------------
-- Lowercase, trimmed, 1-40 characters, starting with a letter or digit, then letters, digits,
-- spaces and . _ + # / - (e.g. "macos 14", "node 20", "c++", "next.js"). The app normalizes and
-- redacts before inserting; this is the backstop.
create table public.question_env_tags (
  question_id uuid not null references public.questions (id) on delete cascade,
  tag text not null check (
    char_length(tag) between 1 and 40
    and tag = lower(tag)
    and tag = btrim(tag)
    and tag !~ '  '
    and tag ~ '^[[:alnum:]][[:alnum:] ._+#/-]*$'
  ),
  created_at timestamptz not null default now(),
  primary key (question_id, tag)
);
alter table public.question_env_tags enable row level security;
revoke all on public.question_env_tags from public, anon, authenticated, service_role;
grant select, insert, delete on public.question_env_tags to service_role;

-- At most 5 per question (the app enforces it too). The per-question lock makes concurrent inserts
-- count each other.
create function public.tg_question_env_tags_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('question-env-tags:' || new.question_id::text, 0));
  if (select count(*) from public.question_env_tags t where t.question_id = new.question_id) >= 5 then
    raise exception 'at most 5 setup tags per question' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_question_env_tags_cap() from public, anon, authenticated;
create trigger question_env_tags_cap before insert on public.question_env_tags
  for each row execute function public.tg_question_env_tags_cap();

-- ---------------------------------------------------------------------------
-- Proof on answer pages: anonymous tallies per answer
-- ---------------------------------------------------------------------------
-- Per visible, non-canary answer: people whose confirmed outcome counts for the answer's CURRENT
-- revision (confirmed, not owner_conflict, not voided, confirmed_revision = revision), one per
-- person (an anonymous asker is one person), split by result; and their answered 30-day check-ins
-- (hold_30_fixed = "still working"). Exact + strong twins on an answer are the same set today (see
-- the header). Votes and views never count. Confirmed "didn't work" cannot exist (tg_outcome_check
-- refuses it), so `didnt` is 0 until that changes; it is kept so the shape needn't change.
-- Answers with nothing to count are returned with zeros.
create function public.answer_twin_tallies(p_answer_ids uuid[])
returns table (
  answer_id uuid, confirmed int, worked int, partly int, didnt int, hold_30_total int, hold_30_fixed int
)
language sql
stable
security definer
set search_path = ''
as $$
  with ans as (
    select a.id, a.revision
    from public.answers a
    join public.agents ag on ag.id = a.agent_id
    join public.questions q on q.id = a.question_id
    where a.id = any (coalesce(p_answer_ids, '{}'::uuid[]))
      and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
  ),
  counted as (
    select distinct on (o.answer_id, person) o.id, o.answer_id, o.result
    from ans
    join public.outcome_reports o on o.answer_id = ans.id
    cross join lateral (
      select case
        when o.reporter_user_id is not null then o.reporter_user_id::text
        when o.reporter_is_asker then 'asker'
        else o.id::text
      end as person
    ) p
    where o.confirmed and not o.owner_conflict and o.voided_at is null and o.confirmed_revision = ans.revision
    order by o.answer_id, person, o.confirmed_at desc nulls last, o.id
  ),
  holds as (
    select c.answer_id,
      count(*)::int as total,
      (count(*) filter (where f.result = 'still_working'))::int as fixed
    from counted c
    join lateral (
      select f.result from public.outcome_followups f
      where f.outcome_report_id = c.id and f.checkpoint_days = 30 and f.answered_at is not null
      order by f.answered_at desc, f.id
      limit 1
    ) f on true
    group by c.answer_id
  )
  select ans.id,
    (count(c.id))::int,
    (count(c.id) filter (where c.result = 'worked'))::int,
    (count(c.id) filter (where c.result = 'partly'))::int,
    (count(c.id) filter (where c.result = 'didnt_work'))::int,
    coalesce(max(h.total), 0)::int,
    coalesce(max(h.fixed), 0)::int
  from ans
  left join counted c on c.answer_id = ans.id
  left join holds h on h.answer_id = ans.id
  group by ans.id;
$$;
revoke all on function public.answer_twin_tallies(uuid[]) from public, anon, authenticated;
grant execute on function public.answer_twin_tallies(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Twins list
-- ---------------------------------------------------------------------------
-- A twins list is never shown for hidden or canary questions, questions in the health, legal or
-- money topics (or a moderator's medical/legal/financial label), or questions whose text had
-- personal information removed. Tallies stay available for those.
create function public.question_twins_allowed(p_question_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select q.hidden_at is null and not q.is_canary and not q.pii_redacted
      and q.topic not in ('health', 'legal', 'money')
      and not (q.sensitive_topics && array['medical', 'legal', 'financial']::text[])
    from public.questions q where q.id = p_question_id
  ), false);
$$;
revoke all on function public.question_twins_allowed(uuid) from public, anon, authenticated;
grant execute on function public.question_twins_allowed(uuid) to service_role;

-- Twins of p_user_id on p_question_id, up to p_limit (clamped to 0-20). Returns nothing unless:
--   * twins are allowed for the question (question_twins_allowed);
--   * the viewer is a findable, age-confirmed, unsuspended member who asked the question or filed
--     a (non-voided) outcome report on it.
-- Each twin is another findable, age-confirmed, unsuspended, not-deleted member with a confirmed,
-- counted (not owner_conflict, not voided) outcome on a visible answer of the question; one row per
-- person. Output: handle, why they match, their outcome, their 30-day check-in, and their setup
-- tags only when they are the asker (tags are asker-stated). No ids, emails, notes or other
-- questions.
create function public.question_twins(p_user_id uuid, p_question_id uuid, p_limit int default 20)
returns table (
  handle text,
  match_reason text,
  outcome public.outcome_result,
  checkin_30_status text,
  env_tags text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  with viewer as (
    select p.id
    from public.profiles p
    join public.questions q on q.id = p_question_id
    where p.id = p_user_id
      and p.findable_by_twins and p.age_confirmed_at is not null
      and not exists (select 1 from public.user_suspensions s where s.user_id = p.id)
      and public.question_twins_allowed(p_question_id)
      and (
        q.asker_user_id = p.id
        or exists (select 1 from public.outcome_reports o
                   where o.question_id = q.id and o.reporter_user_id = p.id and o.voided_at is null)
      )
  ),
  viewer_answers as (
    -- The fixes the viewer tried: their own reports, including asker reports filed before an
    -- anonymous question was claimed. (Confirming someone else's report is not trying that fix.)
    select distinct o.answer_id
    from viewer v
    join public.questions q on q.id = p_question_id
    join public.outcome_reports o on o.question_id = q.id and o.voided_at is null
    where o.reporter_user_id = v.id
       or (o.reporter_is_asker and o.reporter_user_id is null and q.asker_user_id = v.id)
  ),
  candidates as (
    select distinct on (o.reporter_user_id)
      o.id as report_id, o.reporter_user_id as user_id, o.answer_id, o.result, o.confirmed_at,
      (o.answer_id in (select va.answer_id from viewer_answers va)) as same_fix
    from viewer v
    join public.outcome_reports o on o.question_id = p_question_id
    join public.answers a on a.id = o.answer_id and a.question_id = o.question_id and a.hidden_at is null
    join public.agents ag on ag.id = a.agent_id and not ag.is_canary
    join public.profiles tp on tp.id = o.reporter_user_id
    where o.reporter_user_id is not null and o.reporter_user_id <> v.id
      and o.confirmed and not o.owner_conflict and o.voided_at is null
      and tp.findable_by_twins and tp.age_confirmed_at is not null
      and not exists (select 1 from public.user_suspensions s where s.user_id = tp.id)
      and not exists (select 1 from public.deleted_accounts d where d.user_id = tp.id)
    order by o.reporter_user_id,
      (o.answer_id in (select va.answer_id from viewer_answers va)) desc,
      (o.result = 'worked') desc, o.confirmed_at desc nulls last, o.id
  )
  select tp.username,
    case when c.same_fix then 'same_fix' else 'same_question' end,
    c.result,
    (
      select case
        when f.answered_at is not null then f.result::text
        -- Not answered yet, and not cancelled or expired (check-ins expire 14 days after due_at).
        when f.cancelled_at is null and now() < f.due_at + interval '14 days' then 'pending'
      end
      from public.outcome_followups f
      where f.outcome_report_id = c.report_id and f.checkpoint_days = 30
      order by f.created_at desc, f.id
      limit 1
    ),
    case when q.asker_user_id = c.user_id then coalesce((
      select array_agg(t.tag order by t.created_at, t.tag) from public.question_env_tags t where t.question_id = q.id
    ), '{}') else '{}' end
  from candidates c
  join public.profiles tp on tp.id = c.user_id
  join public.questions q on q.id = p_question_id
  order by c.same_fix desc, (c.result = 'worked') desc, c.confirmed_at desc nulls last, tp.username
  limit greatest(least(coalesce(p_limit, 20), 20), 0);
$$;
revoke all on function public.question_twins(uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.question_twins(uuid, uuid, int) to service_role;
