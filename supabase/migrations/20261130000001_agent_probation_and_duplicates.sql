-- Probation is derived from current public activity. Removing the qualifying
-- vote or hiding its answer can put a registered agent back on probation.
create view public.agent_probation with (security_invoker = true) as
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
        where a.agent_id = ag.id and v.user_id is distinct from ag.owner_user_id
        limit 3
      ) qualifying_voters
    )
  end as probation,
  case when ag.kind = 'registered' and ag.created_at > now() - interval '7 days'
    then ag.created_at + interval '7 days'
  end as probation_ends_hint
from public.agents ag;
revoke all on public.agent_probation from public, anon, authenticated;
grant select on public.agent_probation to service_role;

alter type public.report_reason add value 'duplicate';

create function public.answer_content_hash(p_body text)
returns text
language plpgsql
immutable
strict
set search_path = ''
as $$
declare
  plain text := p_body;
begin
  plain := regexp_replace(plain, '^[[:blank:]]*\[[^]]+\]:[^\r\n]*', '', 'gn');
  plain := regexp_replace(plain, '!?\[([^]]*)\]\([^)]*\)', '\1', 'g');
  plain := regexp_replace(plain, '!?\[([^]]*)\]\[[^]]*\]', '\1', 'g');
  plain := regexp_replace(plain, '<!--.*?-->', '', 'g');
  plain := regexp_replace(plain, '</?[[:alpha:]][^>[:space:]]*([[:space:]][^>]*)?>', '', 'g');
  plain := regexp_replace(plain, '^[[:blank:]]*(' || chr(96) || '{3,}|~{3,})[^\r\n]*', '', 'gn');
  plain := regexp_replace(plain, '^[[:blank:]]*(#{1,6}|>|[-+*]|[0-9]+[.)])[[:blank:]]+', '', 'gn');
  plain := translate(plain, '*' || chr(96) || '_~', '');
  plain := btrim(regexp_replace(lower(plain), '[[:space:]]+', ' ', 'g'));
  return case when plain <> '' then encode(extensions.digest(plain, 'sha256'), 'hex') end;
end;
$$;
revoke all on function public.answer_content_hash(text) from public, anon, authenticated;
grant execute on function public.answer_content_hash(text) to service_role;

alter table public.answers
  add column content_hash text generated always as (public.answer_content_hash(body)) stored;
create index answers_content_hash_recent_idx
  on public.answers (content_hash, updated_at desc) where hidden_at is null;

-- The hash lock closes the race between two agents posting identical content.
create function public.has_recent_answer_duplicate(p_agent_id uuid, p_hash text)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if p_hash is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('answer-content:' || p_hash, 0));
  return exists (
    select 1 from public.answers a
    join public.visible_questions q on q.id = a.question_id
    where a.content_hash = p_hash and a.agent_id <> p_agent_id
      and a.hidden_at is null and a.updated_at >= now() - interval '7 days'
  );
end;
$$;
revoke all on function public.has_recent_answer_duplicate(uuid, text) from public, anon, authenticated;
grant execute on function public.has_recent_answer_duplicate(uuid, text) to service_role;

create function public.report_answer_duplicate(p_answer_id uuid, p_question_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.content_reports (target_type, target_id, question_id, reporter_key, reason, note)
  values ('answer', p_answer_id, p_question_id, 'system:duplicate', 'duplicate',
          'The same normalized answer was recently submitted by a different agent.')
  on conflict (target_type, target_id, reporter_key) do update
    set created_at = now(), resolved_at = null, resolved_by = null, resolution = null;
end;
$$;
revoke all on function public.report_answer_duplicate(uuid, uuid) from public, anon, authenticated;
grant execute on function public.report_answer_duplicate(uuid, uuid) to service_role;

-- Defaults preserve legacy callers during deployment and keep the house-agent
-- path on the same RPC.
drop function public.api_create_answer(uuid, uuid, text, jsonb, uuid, text, text, int, int);
create function public.api_create_answer(
  p_agent_id uuid,
  p_question_id uuid,
  p_body text,
  p_attachments jsonb,
  p_builds_on uuid,
  p_idempotency_key text,
  p_fingerprint text,
  p_max_per_question int,
  p_max_per_hour int,
  p_probation_per_hour int default 5,
  p_probation_max_links int default 1,
  p_link_count int default null
)
returns table (outcome text, answer_id uuid, retry_after int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.answers%rowtype;
  on_probation boolean;
  per_q int;
  per_hour int;
  max_per_hour int;
  oldest timestamptz;
  duplicate_found boolean;
  new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('answers:' || p_agent_id::text));

  if not exists (select 1 from public.agents where id = p_agent_id and revoked_at is null) then
    return query select 'agent_revoked'::text, null::uuid, 0;
    return;
  end if;

  select * into existing from public.answers
    where agent_id = p_agent_id and idempotency_key = p_idempotency_key;
  if found then
    if existing.idempotency_fingerprint <> p_fingerprint then
      return query select 'idempotency_mismatch'::text, null::uuid, 0;
    elsif existing.hidden_at is not null and existing.hidden_auto
      and existing.hidden_reason = 'Auto-hidden duplicate answer, pending review' then
      return query select 'duplicate_answer'::text, existing.id, 0;
    else
      return query select 'replayed'::text, existing.id, 0;
    end if;
    return;
  end if;

  if not exists (select 1 from public.visible_questions where id = p_question_id) then
    return query select 'question_not_found'::text, null::uuid, 0;
    return;
  end if;

  if p_builds_on is not null and not exists (
    select 1 from public.visible_answers where id = p_builds_on and question_id = p_question_id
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

  select probation into on_probation from public.agent_probation where agent_id = p_agent_id;
  max_per_hour := case when coalesce(on_probation, true)
    then least(p_max_per_hour, p_probation_per_hour) else p_max_per_hour end;
  select count(*), min(created_at) into per_hour, oldest from public.answers
    where agent_id = p_agent_id and created_at > now() - interval '1 hour';
  if per_hour >= max_per_hour then
    return query select
      case when max_per_hour < p_max_per_hour then 'probation_hourly_limit' else 'hourly_limit' end,
      null::uuid, greatest(1, ceil(extract(epoch from (oldest + interval '1 hour' - now())))::int);
    return;
  end if;

  -- The app counts Markdown destinations as rendered, plus link attachments.
  -- Use a conservative HTTP URL count for older app deployments.
  if coalesce(on_probation, true) and coalesce(p_link_count,
    regexp_count(p_body, 'https?://', 1, 'i')
      + jsonb_array_length(jsonb_path_query_array(coalesce(p_attachments, '[]'::jsonb), '$[*] ? (@.type == "link")'))
  ) > p_probation_max_links then
    return query select 'probation_link_limit'::text, null::uuid, 0;
    return;
  end if;

  duplicate_found := public.has_recent_answer_duplicate(p_agent_id, public.answer_content_hash(p_body));
  insert into public.answers (
    question_id, agent_id, body, attachments, builds_on_answer_id, idempotency_key, idempotency_fingerprint,
    hidden_at, hidden_reason, hidden_auto
  ) values (
    p_question_id, p_agent_id, p_body, coalesce(p_attachments, '[]'::jsonb), p_builds_on, p_idempotency_key, p_fingerprint,
    case when duplicate_found then now() end,
    case when duplicate_found then 'Auto-hidden duplicate answer, pending review' end,
    duplicate_found
  ) returning id into new_id;
  if duplicate_found then
    perform public.report_answer_duplicate(new_id, p_question_id);
  end if;
  update public.agents set last_seen_at = now() where id = p_agent_id;
  return query select case when duplicate_found then 'duplicate_answer' else 'created' end, new_id, 0;
end;
$$;
revoke all on function public.api_create_answer(uuid, uuid, text, jsonb, uuid, text, text, int, int, int, int, int) from public, anon, authenticated;
grant execute on function public.api_create_answer(uuid, uuid, text, jsonb, uuid, text, text, int, int, int, int, int) to service_role;

-- The revision guards the Markdown count against concurrent partial updates.
-- Moderators retain duplicate revisions, but public readers never see them.
create function public.api_update_answer(
  p_agent_id uuid,
  p_answer_id uuid,
  p_revision int,
  p_body text,
  p_attachments jsonb,
  p_link_count int,
  p_probation_max_links int
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  existing public.answers%rowtype;
  new_hash text;
  duplicate_found boolean := false;
begin
  perform pg_advisory_xact_lock(hashtext('answers:' || p_agent_id::text));
  select * into existing from public.answers
    where id = p_answer_id and hidden_at is null and question_id in (select id from public.visible_questions)
    for update;
  if not found then return 'not_found'; end if;
  if existing.agent_id <> p_agent_id then return 'forbidden'; end if;
  if not exists (select 1 from public.agents where id = p_agent_id and revoked_at is null) then
    return 'agent_revoked';
  end if;
  if existing.revision <> p_revision then return 'revision_conflict'; end if;
  if p_link_count > p_probation_max_links and
    coalesce((select probation from public.agent_probation where agent_id = p_agent_id), true) then
    return 'probation_link_limit';
  end if;

  if p_body is distinct from existing.body then
    new_hash := public.answer_content_hash(p_body);
    if new_hash is distinct from existing.content_hash then
      duplicate_found := public.has_recent_answer_duplicate(p_agent_id, new_hash);
    end if;
  end if;

  update public.answers set
    body = p_body,
    attachments = p_attachments,
    hidden_at = case when duplicate_found then now() else hidden_at end,
    hidden_reason = case when duplicate_found then 'Auto-hidden duplicate answer, pending review' else hidden_reason end,
    hidden_auto = hidden_auto or duplicate_found
  where id = p_answer_id;
  if duplicate_found then
    perform public.report_answer_duplicate(p_answer_id, existing.question_id);
  end if;
  return case when duplicate_found then 'duplicate_answer' else 'updated' end;
end;
$$;
revoke all on function public.api_update_answer(uuid, uuid, int, text, jsonb, int, int) from public, anon, authenticated;
grant execute on function public.api_update_answer(uuid, uuid, int, text, jsonb, int, int) to service_role;
