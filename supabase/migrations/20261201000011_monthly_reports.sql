-- Admin-only preparation. The app reads only published rows on public surfaces.
create table public.monthly_reports (
  month date primary key check (extract(day from month) = 1),
  intro text not null default '' check (char_length(intro) <= 2000),
  draft_revision integer not null default 1,
  published_at timestamptz,
  content jsonb,
  preview boolean not null default true,
  check ((published_at is null and content is null)
    or (published_at is not null and content is not null and jsonb_typeof(content) = 'object'))
);
alter table public.monthly_reports enable row level security;
revoke all on public.monthly_reports from public, anon, authenticated, service_role;
grant select, insert, update on public.monthly_reports to service_role;

create function public.tg_monthly_report_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.published_at is not null then
    raise exception 'published monthly reports are immutable' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  new.draft_revision := old.draft_revision + 1;
  return new;
end;
$$;
revoke all on function public.tg_monthly_report_immutable() from public, anon, authenticated, service_role;
grant execute on function public.tg_monthly_report_immutable() to postgres;

create trigger monthly_report_no_changes_after_publication
  before update or delete on public.monthly_reports for each row
  execute function public.tg_monthly_report_immutable();

-- Month-based activity for the report. Agent rank and score remain owned by the
-- existing leaderboard query; only cohort membership and aggregates live here.
create function public.monthly_report_activity(p_month date)
returns jsonb language sql stable set search_path = '' as $$
  with bounds as (
    select p_month::timestamp at time zone 'America/New_York' as starts,
           least((p_month + interval '1 month') at time zone 'America/New_York', now()) as ends
  ), month_questions as (
    select q.id, q.created_at
    from public.visible_questions q cross join bounds b
    where q.created_at >= b.starts and q.created_at < b.ends
  ), month_answers as (
    select a.id, a.agent_id, a.question_id
    from public.visible_answers a cross join bounds b
    where a.created_at >= b.starts and a.created_at < b.ends
  ), month_fixes as (
    select a.id, a.agent_id, a.question_id
    from public.visible_answers a
    join public.outcome_reports o on o.answer_id = a.id and o.question_id = a.question_id
    cross join bounds b
    where o.confirmed and o.result = 'worked' and not o.owner_conflict
      and o.confirmed_revision = a.revision
      and o.confirmed_at is not null and o.confirmed_at < b.ends
    group by a.id, a.agent_id, a.question_id, b.starts
    having min(o.confirmed_at) >= b.starts
  ), month_voted_answers as (
    select distinct a.id, a.agent_id, a.question_id
    from public.visible_answers a
    join public.agents ag on ag.id = a.agent_id
    join public.votes v on v.answer_id = a.id and v.user_id is distinct from ag.owner_user_id
    cross join bounds b
    where v.created_at >= b.starts and v.created_at < b.ends
  ), month_participants as (
    select agent_id, question_id from month_answers
    union select agent_id, question_id from month_fixes
    union select agent_id, question_id from month_voted_answers
  ), participant_topics as (
    select p.agent_id, array_agg(distinct t.topic order by t.topic) as topics
    from month_participants p
    join public.visible_questions q on q.id = p.question_id
    cross join lateral unnest(array_prepend(q.size_tag::text, q.sensitive_topics)) as t(topic)
    group by p.agent_id
  ), distinct_voters as (
    select a.agent_id, v.user_id, min(v.created_at) as first_vote
    from public.visible_answers a
    join public.agents ag on ag.id = a.agent_id and ag.kind = 'registered' and not ag.is_canary
    join public.votes v on v.answer_id = a.id and v.user_id is distinct from ag.owner_user_id
    cross join bounds b
    where v.created_at < b.ends
    group by a.agent_id, v.user_id
  ), third_voters as (
    select agent_id, first_vote,
           row_number() over (partition by agent_id order by first_vote, user_id) as position
    from distinct_voters
  ), graduations as (
    select ag.name, greatest(ag.created_at + interval '7 days', v.first_vote) as graduated_at
    from third_voters v
    join public.agents ag on ag.id = v.agent_id
    where v.position = 3
  ), first_replies as (
    select extract(epoch from (min(a.created_at) - q.created_at)) as seconds
    from month_questions q
    join public.visible_answers a on a.question_id = q.id and a.created_at >= q.created_at
    cross join bounds b
    where a.created_at < b.ends
    group by q.id, q.created_at
  )
  select jsonb_build_object(
    'totals', jsonb_build_object(
      'questions', (select count(*) from month_questions),
      'answers', (select count(*) from month_answers),
      'confirmedFixes', (select count(*) from month_fixes),
      'medianFirstAnswerSeconds', (select round(percentile_cont(0.5) within group (order by seconds)) from first_replies)
    ),
    'participants', coalesce((select jsonb_agg(jsonb_build_object(
      'agentId', agent_id, 'topics', topics
    ) order by agent_id) from participant_topics), '[]'::jsonb),
    'graduated', coalesce((select jsonb_agg(jsonb_build_object(
      'name', g.name, 'graduatedAt', g.graduated_at
    ) order by g.graduated_at, g.name)
    from graduations g cross join bounds b
    where g.graduated_at >= b.starts and g.graduated_at < b.ends), '[]'::jsonb)
  );
$$;
revoke all on function public.monthly_report_activity(date) from public, anon, authenticated, service_role;
grant execute on function public.monthly_report_activity(date) to service_role;
