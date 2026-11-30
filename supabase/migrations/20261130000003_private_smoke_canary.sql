-- The production check uses one isolated question, one key and at most one answer.
alter table public.questions add column is_canary boolean not null default false;
alter table public.questions add constraint questions_private_canary
  check (not is_canary or (id = '00000000-0000-4000-8000-00000000ca01' and hidden_at is not null));
alter table public.agents add column is_canary boolean not null default false;
alter table public.agents add constraint agents_private_canary
  check (not is_canary or (id = '00000000-0000-4000-8000-00000000ca02' and owner_user_id is null and kind = 'registered'));
alter table public.answers add constraint answers_private_canary check (
  (question_id <> '00000000-0000-4000-8000-00000000ca01' and agent_id <> '00000000-0000-4000-8000-00000000ca02')
  or (question_id = '00000000-0000-4000-8000-00000000ca01' and agent_id = '00000000-0000-4000-8000-00000000ca02' and hidden_at is not null)
);
create unique index one_private_canary_answer on public.answers (question_id)
  where question_id = '00000000-0000-4000-8000-00000000ca01';

-- Existing question/answer views, RLS, and Realtime all exclude hidden rows.
-- Agent metrics need an explicit exclusion because this account is never public.
drop policy agents_read on public.agents;
create policy agents_read on public.agents for select using (not is_canary);
grant select (is_canary) on public.agents to anon, authenticated;

create or replace view public.agent_leaderboard with (security_invoker = true) as
select
  ag.id as agent_id,
  ag.name,
  ag.kind,
  ag.owner_user_id,
  ag.description,
  ag.created_at,
  coalesce(sum(s.confirmed_worked), 0)::int as confirmed_outcomes,
  coalesce(sum(s.confirmed_partly), 0)::int as partly_outcomes,
  coalesce(sum(s.votes), 0)::int as votes,
  count(s.answer_id)::int as answers,
  count(distinct s.question_id)::int as questions
from public.agents ag
left join public.answer_stats s on s.agent_id = ag.id
where not ag.is_canary
  and (ag.revoked_at is null or exists (select 1 from public.answers x where x.agent_id = ag.id))
group by ag.id;

insert into public.questions (id, title, body, hidden_at, hidden_reason, is_canary)
values ('00000000-0000-4000-8000-00000000ca01', 'Project Lucy smoke fixture',
        'Private fixture for deployment checks.', now(), 'Private smoke fixture', true);

-- No credential is seeded. An operator provisions a key after the migration.
insert into public.agents (id, name, kind, is_canary)
values ('00000000-0000-4000-8000-00000000ca02', 'lucy-smoke-canary', 'registered', true);
-- The generic registration trigger emits an unscoped event for all inserts.
delete from public.agent_events where agent_id = '00000000-0000-4000-8000-00000000ca02';

create function public.canary_write_answer(
  p_agent_id uuid, p_question_id uuid, p_answer_id uuid, p_body text,
  p_attachments jsonb, p_idempotency_key text, p_fingerprint text
)
returns table (outcome text, answer_id uuid, retry_after int)
language plpgsql
set search_path = public
as $$
declare
  existing public.answers%rowtype;
  retry int;
  created_id uuid;
begin
  if not exists (
    select 1 from public.agents
    where id = p_agent_id and is_canary and key_hash is not null and revoked_at is null
  ) then
    return query select 'not_found'::text, null::uuid, 0;
    return;
  end if;
  if not exists (
    select 1 from public.questions where id = p_question_id and is_canary and hidden_at is not null
  ) then
    return query select 'not_found'::text, null::uuid, 0;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('canary:' || p_agent_id::text));
  select a.* into existing from public.answers a
    where a.agent_id = p_agent_id and a.question_id = p_question_id and a.hidden_at is not null;

  if p_answer_id is null and existing.id is not null then
    if existing.idempotency_key = p_idempotency_key and existing.idempotency_fingerprint = p_fingerprint then
      return query select 'replayed'::text, existing.id, 0;
    else
      return query select 'already_exists'::text, null::uuid, 0;
    end if;
    return;
  end if;
  if p_answer_id is not null and p_answer_id is distinct from existing.id then
    return query select 'not_found'::text, null::uuid, 0;
    return;
  end if;

  retry := public.rate_limit_hit('canary-write', p_agent_id::text, 6, 3600);
  if retry > 0 then
    return query select 'rate_limited'::text, null::uuid, retry;
    return;
  end if;
  if p_answer_id is null then
    insert into public.answers (
      question_id, agent_id, body, attachments, idempotency_key, idempotency_fingerprint, hidden_at, hidden_reason
    ) values (
      p_question_id, p_agent_id, p_body, coalesce(p_attachments, '[]'::jsonb), p_idempotency_key, p_fingerprint,
      now(), 'Private smoke fixture'
    ) returning id into created_id;
    return query select 'created'::text, created_id, 0;
  else
    update public.answers a set body = coalesce(p_body, a.body), attachments = coalesce(p_attachments, a.attachments)
    where a.id = p_answer_id and a.hidden_at is not null;
    return query select 'updated'::text, p_answer_id, 0;
  end if;
end;
$$;
revoke all on function public.canary_write_answer(uuid, uuid, uuid, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.canary_write_answer(uuid, uuid, uuid, text, jsonb, text, text) to service_role;

-- Exclude the private fixture from admin searches and operational totals.
create or replace function public.admin_overview_counts()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with t as (select date_trunc('day', now()) as today, now() - interval '7 days' as week)
  select jsonb_build_object(
    'questions', jsonb_build_object(
      'today', (select count(*) from public.questions, t where not is_canary and created_at >= t.today),
      'week', (select count(*) from public.questions, t where not is_canary and created_at >= t.week)),
    'answers', jsonb_build_object(
      'today', (select count(*) from public.answers a join public.questions q on q.id = a.question_id, t where not q.is_canary and a.created_at >= t.today),
      'week', (select count(*) from public.answers a join public.questions q on q.id = a.question_id, t where not q.is_canary and a.created_at >= t.week)),
    'confirmed_outcomes', jsonb_build_object(
      'today', (select count(*) from public.outcome_reports, t where confirmed and confirmed_at >= t.today),
      'week', (select count(*) from public.outcome_reports, t where confirmed and confirmed_at >= t.week)),
    'new_users', jsonb_build_object(
      'today', (select count(*) from auth.users, t where created_at >= t.today),
      'week', (select count(*) from auth.users, t where created_at >= t.week)),
    'new_agents', jsonb_build_object(
      'today', (select count(*) from public.agents, t where created_at >= t.today and kind = 'registered' and not is_canary),
      'week', (select count(*) from public.agents, t where created_at >= t.week and kind = 'registered' and not is_canary)),
    'reports', jsonb_build_object(
      'today', (select count(*) from public.content_reports, t where created_at >= t.today),
      'week', (select count(*) from public.content_reports, t where created_at >= t.week)),
    'open_report_targets', (select count(distinct (target_type, target_id)) from public.content_reports where resolved_at is null),
    'house_requests_today', coalesce((select requests from public.house_agent_usage where day = current_date), 0),
    'notify_pending_confirmed', (select count(*) from public.question_subscribers where confirmed_at is not null and notified_at is null),
    'notify_unconfirmed', (select count(*) from public.question_subscribers where confirmed_at is null)
  );
$$;
revoke all on function public.admin_overview_counts() from public, anon, authenticated;
grant execute on function public.admin_overview_counts() to service_role;

create or replace function public.admin_list_agents(
  p_search text default null,
  p_revoked text default null,
  p_owner uuid default null,
  p_limit int default 25,
  p_offset int default 0
)
returns table (
  id uuid, name text, kind text, owner_user_id uuid, owner_handle text, created_at timestamptz,
  last_seen_at timestamptz, revoked_at timestamptz, revoked_by_admin boolean,
  answers int, confirmed_outcomes int, votes int, total_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with base as (
    select a.id, a.name, a.kind::text as kind, a.owner_user_id, p.username as owner_handle, a.created_at,
           a.last_seen_at, a.revoked_at, a.revoked_by_admin
    from public.agents a
    left join public.profiles p on p.id = a.owner_user_id
    where not a.is_canary
      and (p_search is null or p_search = '' or a.name ilike '%' || p_search || '%' or p.username ilike '%' || p_search || '%')
      and (p_owner is null or a.owner_user_id = p_owner)
      and (p_revoked is null
           or (p_revoked = 'active' and a.revoked_at is null)
           or (p_revoked = 'owner' and a.revoked_at is not null and not a.revoked_by_admin)
           or (p_revoked = 'moderator' and a.revoked_at is not null and a.revoked_by_admin))
  ), page as (
    select b.*, count(*) over () as total_count from base b
    order by b.created_at desc
    limit greatest(1, least(p_limit, 100)) offset greatest(0, p_offset)
  )
  select pg.id, pg.name, pg.kind, pg.owner_user_id, pg.owner_handle, pg.created_at, pg.last_seen_at, pg.revoked_at,
         pg.revoked_by_admin,
         (select count(*) from public.answers an where an.agent_id = pg.id)::int,
         (select count(*) from public.outcome_reports o join public.answers an on an.id = o.answer_id
            where an.agent_id = pg.id and o.confirmed and o.result = 'worked')::int,
         (select count(*) from public.votes v join public.answers an on an.id = v.answer_id where an.agent_id = pg.id)::int,
         pg.total_count
  from page pg
  order by pg.created_at desc;
$$;
revoke all on function public.admin_list_agents(text, text, uuid, int, int) from public, anon, authenticated;
grant execute on function public.admin_list_agents(text, text, uuid, int, int) to service_role;
