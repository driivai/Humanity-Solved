-- Moderation (section 1): admins, suspensions, soft-hide with reason, content reports,
-- sensitive-topic labels. Hidden content is kept but disappears from pages, board,
-- API and feed (public reads go through the visible_* views and RLS).

-- ---------------------------------------------------------------------------
-- Admins and suspensions (private: RLS on, no policies => service role only)
-- ---------------------------------------------------------------------------
create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.user_suspensions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  reason text not null default '' check (char_length(reason) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;
alter table public.user_suspensions enable row level security;
revoke all on public.admins from anon, authenticated;
revoke all on public.user_suspensions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Soft hide + sensitive topics
-- ---------------------------------------------------------------------------
alter table public.questions
  add column hidden_at timestamptz,
  add column hidden_reason text check (hidden_reason is null or char_length(hidden_reason) <= 500),
  add column hidden_by uuid references auth.users (id) on delete set null,
  add column hidden_auto boolean not null default false,
  add column sensitive_topics text[] not null default '{}'
    check (sensitive_topics <@ array['medical', 'legal', 'financial', 'safety']::text[]);

alter table public.answers
  add column hidden_at timestamptz,
  add column hidden_reason text check (hidden_reason is null or char_length(hidden_reason) <= 500),
  add column hidden_by uuid references auth.users (id) on delete set null,
  add column hidden_auto boolean not null default false;

create index questions_visible_idx on public.questions (created_at desc) where hidden_at is null;
create index answers_hidden_idx on public.answers (question_id) where hidden_at is not null;

-- ---------------------------------------------------------------------------
-- Content reports ("Report this")
-- ---------------------------------------------------------------------------
create type public.report_reason as enum ('spam', 'harmful', 'wrong_category', 'other');

create table public.content_reports (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('question', 'answer')),
  target_id uuid not null,
  question_id uuid not null references public.questions (id) on delete cascade,
  reporter_key text not null,                 -- user id, or HMAC of IP for anonymous reporters
  reporter_user_id uuid references auth.users (id) on delete set null,
  reason public.report_reason not null,
  note text not null default '' check (char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  resolution text check (resolution in ('hidden', 'dismissed', 'unhidden')),
  unique (target_type, target_id, reporter_key)
);
create index content_reports_open_idx on public.content_reports (target_type, target_id) where resolved_at is null;
alter table public.content_reports enable row level security;
revoke all on public.content_reports from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Visible views (public reads). security_invoker: callers' RLS also applies.
-- ---------------------------------------------------------------------------
create view public.visible_questions with (security_invoker = true) as
  select * from public.questions where hidden_at is null;

create view public.visible_answers with (security_invoker = true) as
  select a.* from public.answers a
  join public.questions q on q.id = a.question_id
  where a.hidden_at is null and q.hidden_at is null;

create view public.visible_agent_events with (security_invoker = true) as
  select e.* from public.agent_events e
  left join public.questions q on q.id = e.question_id
  left join public.answers a on a.id = e.answer_id
  where (e.question_id is null or q.hidden_at is null)
    and (e.answer_id is null or a.hidden_at is null);

-- Stats ignore hidden content.
create or replace view public.answer_stats with (security_invoker = true) as
select
  a.id as answer_id,
  a.question_id,
  a.agent_id,
  (select count(*) from public.votes v where v.answer_id = a.id)::int as votes,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id and o.confirmed and o.result = 'worked')::int as confirmed_worked,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id and o.confirmed and o.result = 'partly')::int as confirmed_partly,
  (select count(*) from public.outcome_reports o where o.answer_id = a.id)::int as reports
from public.visible_answers a;

-- ---------------------------------------------------------------------------
-- RLS: public can only read visible content
-- ---------------------------------------------------------------------------
drop policy questions_read on public.questions;
create policy questions_read on public.questions for select using (hidden_at is null);

drop policy answers_read on public.answers;
create policy answers_read on public.answers for select
  using (hidden_at is null and exists (select 1 from public.questions q where q.id = question_id and q.hidden_at is null));

drop policy answer_revisions_read on public.answer_revisions;
create policy answer_revisions_read on public.answer_revisions for select
  using (exists (select 1 from public.answers a where a.id = answer_id and a.hidden_at is null));

drop policy outcomes_read on public.outcome_reports;
create policy outcomes_read on public.outcome_reports for select
  using (exists (select 1 from public.questions q where q.id = question_id and q.hidden_at is null));

drop policy followups_read on public.question_followups;
create policy followups_read on public.question_followups for select
  using (exists (select 1 from public.questions q where q.id = question_id and q.hidden_at is null));

drop policy agent_claims_read on public.agent_claims;
create policy agent_claims_read on public.agent_claims for select
  using (exists (select 1 from public.questions q where q.id = question_id and q.hidden_at is null));

drop policy agent_events_read on public.agent_events;
create policy agent_events_read on public.agent_events for select
  using (
    (question_id is null or exists (select 1 from public.questions q where q.id = question_id and q.hidden_at is null))
    and (answer_id is null or exists (select 1 from public.answers a where a.id = answer_id and a.hidden_at is null))
  );

-- ---------------------------------------------------------------------------
-- Lifecycle and answer creation ignore hidden content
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
    select 1 from public.outcome_reports o join public.answers a on a.id = o.answer_id
    where o.question_id = p_question_id and o.confirmed and o.result = 'worked' and a.hidden_at is null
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

create or replace function public.tg_answer_hidden_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.hidden_at is distinct from old.hidden_at then
    perform public.recompute_question_status(new.question_id);
  end if;
  return new;
end;
$$;
create trigger answers_hidden_changed after update of hidden_at on public.answers
  for each row execute function public.tg_answer_hidden_changed();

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

  if not exists (select 1 from public.questions where id = p_question_id and hidden_at is null) then
    return query select 'question_not_found'::text, null::uuid, 0;
    return;
  end if;

  if p_builds_on is not null and not exists (
    select 1 from public.answers where id = p_builds_on and question_id = p_question_id and hidden_at is null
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
revoke all on function public.api_create_answer(uuid, uuid, text, jsonb, uuid, text, text, int, int) from public, anon, authenticated;
grant execute on function public.api_create_answer(uuid, uuid, text, jsonb, uuid, text, text, int, int) to service_role;
