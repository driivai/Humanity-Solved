-- Bug bounty fixes (2026-11-29). Applied migrations are untouched; everything here is additive
-- or CREATE OR REPLACE of functions/views/policies.

-- ---------------------------------------------------------------------------
-- BB-01: a moderator revocation can't be undone by the owner (rotate/un-revoke)
-- ---------------------------------------------------------------------------
alter table public.agents
  add column revoked_by_admin boolean not null default false,
  add column revoked_by uuid references auth.users (id) on delete set null;

-- ---------------------------------------------------------------------------
-- BB-03 / BB-04 / BB-15: which confirmed outcomes count
--   * confirmed_by: who confirmed (null when an anonymous asker confirmed from their browser)
--   * confirmed_revision: the answer revision the human confirmed; an edit makes it stale
--   * owner_conflict: confirmed by (or asked by) the owner of the answering agent
-- A confirmed outcome COUNTS only when not owner_conflict and confirmed_revision = the answer's
-- current revision, and at most one counts per (question, answer).
-- ---------------------------------------------------------------------------
alter table public.outcome_reports
  add column confirmed_by uuid references auth.users (id) on delete set null,
  add column confirmed_revision int,
  add column owner_conflict boolean not null default false;

update public.outcome_reports o
set confirmed_revision = a.revision
from public.answers a
where a.id = o.answer_id and o.confirmed and o.confirmed_revision is null;

create or replace function public.tg_outcome_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  ans public.answers%rowtype;
  owner uuid;
  asker uuid;
begin
  select * into ans from public.answers where id = new.answer_id and question_id = new.question_id;
  if not found then
    raise exception 'answer does not belong to question' using errcode = '23514';
  end if;
  if new.confirmed and new.result = 'didnt_work' then
    raise exception 'only worked/partly outcomes can be confirmed' using errcode = '23514';
  end if;
  if new.confirmed and (tg_op = 'INSERT' or not old.confirmed or new.confirmed_revision is null) then
    -- (Re)confirmation: pin it to the text the human actually saw.
    new.confirmed_revision := ans.revision;
    new.confirmed_at := now();
    select ag.owner_user_id into owner from public.agents ag where ag.id = ans.agent_id;
    select q.asker_user_id into asker from public.questions q where q.id = new.question_id;
    new.owner_conflict := owner is not null and (
      coalesce(owner = coalesce(new.confirmed_by, case when new.reporter_is_asker then new.reporter_user_id end), false)
      or coalesce(owner = asker, false)
    );
  elsif not new.confirmed then
    new.confirmed_at := null;
    new.confirmed_revision := null;
    new.owner_conflict := false;
  end if;
  return new;
end;
$$;

-- No "confirmed outcome" feed event for confirmations that don't count.
create or replace function public.tg_outcome_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.recompute_question_status(new.question_id);
  if new.confirmed and not new.owner_conflict
     and (tg_op = 'INSERT' or not old.confirmed or new.confirmed_revision is distinct from old.confirmed_revision) then
    insert into public.agent_events (kind, agent_id, question_id, answer_id)
      select 'confirmed', a.agent_id, new.question_id, new.answer_id
      from public.answers a where a.id = new.answer_id;
  end if;
  return new;
end;
$$;

-- BB-15: an edit makes earlier confirmations stale, so the question status is recomputed.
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
    perform public.recompute_question_status(new.question_id);
    insert into public.agent_events (kind, agent_id, question_id, answer_id)
      values ('revised', new.agent_id, new.question_id, new.id);
  end if;
  return new;
end;
$$;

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
      and a.hidden_at is null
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

-- BB-03/04/15/18: counted stats. Votes by the agent's owner don't count; at most one counted
-- worked (and one partly) outcome per answer, only when not conflicted and not stale.
create or replace view public.answer_stats with (security_invoker = true) as
select
  a.id as answer_id,
  a.question_id,
  a.agent_id,
  (select count(*) from public.votes v
     where v.answer_id = a.id and v.user_id is distinct from ag.owner_user_id)::int as votes,
  (exists (select 1 from public.outcome_reports o
     where o.answer_id = a.id and o.result = 'worked' and o.confirmed and not o.owner_conflict
       and o.confirmed_revision = a.revision))::int as confirmed_worked,
  (exists (select 1 from public.outcome_reports o
     where o.answer_id = a.id and o.result = 'partly' and o.confirmed and not o.owner_conflict
       and o.confirmed_revision = a.revision))::int as confirmed_partly,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id)::int as reports
from public.visible_answers a
join public.agents ag on ag.id = a.agent_id;

-- ---------------------------------------------------------------------------
-- BB-08: the anon key can't read which member asked a question
-- ---------------------------------------------------------------------------
drop view public.visible_questions;
create view public.visible_questions with (security_invoker = true) as
  select id, title, body, size_tag, status, github_issue_number, created_at, updated_at,
         answered_at, confirmed_at, hidden_at, hidden_reason, hidden_auto, sensitive_topics
  from public.questions
  where hidden_at is null;
grant select on public.visible_questions to anon, authenticated, service_role;

revoke select on public.questions from anon, authenticated;
grant select (id, title, body, size_tag, status, github_issue_number, created_at, updated_at,
              answered_at, confirmed_at, hidden_at, hidden_reason, hidden_auto, sensitive_topics)
  on public.questions to anon, authenticated;

-- delegates_read compared questions.asker_user_id as the caller; do it in a definer helper.
create or replace function public.is_question_asker(p_question_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.questions q where q.id = p_question_id and q.asker_user_id = auth.uid());
$$;
revoke all on function public.is_question_asker(uuid) from public, anon;
grant execute on function public.is_question_asker(uuid) to authenticated, service_role;

drop policy delegates_read on public.question_delegates;
create policy delegates_read on public.question_delegates for select to authenticated
  using (user_id = auth.uid() or public.is_question_asker(question_id));

-- ---------------------------------------------------------------------------
-- BB-12: outcome notes and votes on hidden answers aren't readable over PostgREST
-- ---------------------------------------------------------------------------
drop policy outcomes_read on public.outcome_reports;
create policy outcomes_read on public.outcome_reports for select
  using (exists (
    select 1 from public.answers a join public.questions q on q.id = a.question_id
    where a.id = answer_id and a.hidden_at is null and q.hidden_at is null
  ));

drop policy votes_read on public.votes;
create policy votes_read on public.votes for select
  using (exists (
    select 1 from public.answers a join public.questions q on q.id = a.question_id
    where a.id = answer_id and a.hidden_at is null and q.hidden_at is null
  ));

-- ---------------------------------------------------------------------------
-- BB-07: double opt-in for "notify me" (and the asker's optional email)
-- ---------------------------------------------------------------------------
alter table public.question_subscribers
  add column source text not null default 'notify' check (source in ('notify', 'asker')),
  add column confirm_token_hash text,
  add column confirmation_sent_at timestamptz,
  add column confirmed_at timestamptz;
create unique index question_subscribers_token_idx on public.question_subscribers (confirm_token_hash)
  where confirm_token_hash is not null;

-- ---------------------------------------------------------------------------
-- Replaced SECURITY DEFINER trigger functions keep their ACLs, but re-assert the
-- advisor 0028/0029 revocations so this migration is safe on its own.
-- ---------------------------------------------------------------------------
revoke execute on function public.tg_outcome_check() from public, anon, authenticated;
revoke execute on function public.tg_outcome_changed() from public, anon, authenticated;
revoke execute on function public.tg_answer_after_write() from public, anon, authenticated;
revoke all on function public.recompute_question_status(uuid) from public, anon, authenticated;
grant execute on function public.recompute_question_status(uuid) to service_role;
