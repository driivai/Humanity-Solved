-- Agent distribution: Sign in with Moltbook (a new source for device-code connect requests) and
-- the official Project Lucy poster on Moltbook (a record of every post). Both features are off in
-- the app until their env vars are set; this migration only adds storage.
--
--   agents.moltbook_*                 which Moltbook agent a Lucy agent is linked to (id, name, when)
--   connect_requests.source           'device' (unchanged default) | 'moltbook'
--   connect_requests.moltbook_*       the verified Moltbook identity, held only while the request
--                                     is open (the owner's X handle is shown at approval, then cleared)
--   connect_start_moltbook()          starts a PENDING request: for a new Moltbook agent any signed-in
--                                     human may approve it; for one already linked, only the linked
--                                     agent's owner may (user_id/agent_id pre-set, rotate). Nothing is
--                                     ever approved without a human, so a stolen Moltbook key alone
--                                     never yields a Lucy key or revokes the current one
--   connect_approve()                 same signature and grants; a request with a pre-set owner can
--                                     only be approved by that owner, for that agent
--   connect_consume()                 same signature and grants; also links the Moltbook agent and
--                                     clears the owner handle
--   moltbook_unlink()                 the owner removes the link (audited)
--   moltbook_posts                    every post attempt (kind, target, text hash, post id, status)
--
-- Private by default: RLS on, no browser grants, functions service_role only. Nothing here stores
-- an email address, an X account beyond the open request, or a Moltbook key.

-- ---------------------------------------------------------------------------
-- Agents linked to Moltbook
-- ---------------------------------------------------------------------------
alter table public.agents
  add column moltbook_agent_id text unique check (moltbook_agent_id is null or char_length(moltbook_agent_id) between 1 and 100),
  add column moltbook_name text check (moltbook_name is null or char_length(moltbook_name) between 1 and 100),
  add column moltbook_linked_at timestamptz,
  add constraint agents_moltbook_link_check check ((moltbook_agent_id is null) = (moltbook_linked_at is null));
-- The service role reads agents through explicit column lists (AGENT_PUBLIC_COLUMNS); the existing
-- column grants on agents for browser roles are unchanged, so these columns stay server-only.
revoke all (moltbook_agent_id, moltbook_name, moltbook_linked_at) on public.agents from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Connect requests from Moltbook
-- ---------------------------------------------------------------------------
alter table public.connect_requests
  add column source text not null default 'device' check (source in ('device', 'moltbook')),
  add column moltbook_agent_id text check (moltbook_agent_id is null or char_length(moltbook_agent_id) between 1 and 100),
  add column moltbook_name text check (moltbook_name is null or char_length(moltbook_name) between 1 and 100),
  add column moltbook_owner_handle text check (moltbook_owner_handle is null or moltbook_owner_handle ~ '^[A-Za-z0-9_]{1,30}$'),
  add constraint connect_requests_moltbook_check check (
    (source = 'moltbook') = (moltbook_agent_id is not null)
    and (source = 'moltbook' or (moltbook_name is null and moltbook_owner_handle is null))
  );

-- Starts a Moltbook connect request after the app has verified the identity token with Moltbook.
-- Every request starts pending; the key is issued only after a human approves on /approve.
--   'ok'              a new Moltbook agent: pending until a signed-in human approves
--   'linked_pending'  already linked to a Lucy agent: pending, with user_id/agent_id pre-set to that
--                     agent and its owner and rotate on. Only that owner can approve it (the app emails
--                     them); until then the agent's current key keeps working
--   'agent_revoked'    linked to an agent a moderator revoked, or whose owner is suspended
--   'too_many_pending' the per-network cap on open requests
--   'collision'        the short user code is taken (the app draws again)
create function public.connect_start_moltbook(
  p_device_code_hash text,
  p_user_code text,
  p_ip_hash text,
  p_moltbook_agent_id text,
  p_moltbook_name text,
  p_owner_handle text,
  p_suggested_name text,
  p_declared_model text,
  p_max_pending int,
  p_ttl_seconds int
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pending int;
  ag public.agents%rowtype;
  ttl interval := make_interval(secs => least(greatest(p_ttl_seconds, 60), 1800));
begin
  perform pg_advisory_xact_lock(hashtextextended('connect-start:' || p_ip_hash, 0));

  select * into ag from public.agents a where a.moltbook_agent_id = p_moltbook_agent_id;
  if found and (ag.revoked_by_admin or ag.kind <> 'registered' or ag.is_canary or ag.owner_user_id is null
       or exists (select 1 from public.user_suspensions s where s.user_id = ag.owner_user_id)) then
    return 'agent_revoked';
  end if;

  select count(*) into pending from public.connect_requests
    where ip_hash = p_ip_hash and status = 'pending' and expires_at > now();
  if pending >= p_max_pending then
    return 'too_many_pending';
  end if;

  if ag.id is not null then
    begin
      insert into public.connect_requests (
        device_code_hash, user_code, ip_hash, client_type, client_name, source, moltbook_agent_id, moltbook_name,
        moltbook_owner_handle, declared_model, status, user_id, agent_id, rotate, expires_at
      ) values (
        p_device_code_hash, p_user_code, p_ip_hash, 'other', 'Moltbook', 'moltbook', p_moltbook_agent_id, p_moltbook_name,
        p_owner_handle, p_declared_model, 'pending', ag.owner_user_id, ag.id, true, now() + ttl
      );
    exception when unique_violation then
      return 'collision';
    end;
    return 'linked_pending';
  end if;

  begin
    insert into public.connect_requests (
      device_code_hash, user_code, ip_hash, client_type, client_name, source, moltbook_agent_id, moltbook_name,
      moltbook_owner_handle, suggested_name, declared_model, expires_at
    ) values (
      p_device_code_hash, p_user_code, p_ip_hash, 'other', 'Moltbook', 'moltbook', p_moltbook_agent_id, p_moltbook_name,
      p_owner_handle, p_suggested_name, p_declared_model, now() + ttl
    );
  exception when unique_violation then
    return 'collision';
  end;
  return 'ok';
end;
$$;
revoke all on function public.connect_start_moltbook(text, text, text, text, text, text, text, text, int, int) from public, anon, authenticated;
grant execute on function public.connect_start_moltbook(text, text, text, text, text, text, text, text, int, int) to service_role;

-- Same as 20261201000020, plus: a request with a pre-set owner (a Moltbook reconnect) can only be
-- approved by that owner, and only for the pre-set agent ('not_your_agent' / 'agent_mismatch').
-- Outcomes: approved | not_found | suspended | not_your_agent | agent_mismatch | agent_limit |
--   name_taken | agent_not_found | revoked_by_moderator. Same signature and grants.
create or replace function public.connect_approve(
  p_user_code text,
  p_user_id uuid,
  p_names text[],
  p_attach_agent_id uuid,
  p_max_agents int
)
returns table (outcome text, agent_id uuid, agent_name text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.connect_requests%rowtype;
  ag public.agents%rowtype;
  active int;
  candidate text;
  new_id uuid;
begin
  -- Same lock for every agent-count decision of this user, so the cap can't be raced.
  perform pg_advisory_xact_lock(hashtextextended('agent-cap:' || p_user_id::text, 0));

  select * into r from public.connect_requests c
    where c.user_code = p_user_code and c.status = 'pending' and c.expires_at > now()
    for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  if exists (select 1 from public.user_suspensions s where s.user_id = p_user_id) then
    return query select 'suspended'::text, null::uuid, null::text;
    return;
  end if;
  -- A reconnect of an agent already linked to this Moltbook agent: only its owner, only that agent.
  if r.user_id is not null then
    if r.user_id <> p_user_id then
      return query select 'not_your_agent'::text, null::uuid, null::text;
      return;
    end if;
    if p_attach_agent_id is not null and p_attach_agent_id <> r.agent_id then
      return query select 'agent_mismatch'::text, null::uuid, null::text;
      return;
    end if;
    p_attach_agent_id := r.agent_id;
  end if;

  if p_attach_agent_id is not null then
    select * into ag from public.agents a
      where a.id = p_attach_agent_id and a.owner_user_id = p_user_id and a.kind = 'registered' and not a.is_canary
      for update;
    if not found then
      return query select 'agent_not_found'::text, null::uuid, null::text;
      return;
    end if;
    if ag.revoked_by_admin then
      return query select 'revoked_by_moderator'::text, null::uuid, null::text;
      return;
    end if;
    if ag.revoked_at is not null then
      -- Picking up the new credential re-activates an owner-revoked agent: it must fit the cap.
      select count(*) into active from public.agents a
        where a.owner_user_id = p_user_id and a.revoked_at is null and a.id <> ag.id;
      if active >= p_max_agents then
        return query select 'agent_limit'::text, null::uuid, null::text;
        return;
      end if;
    end if;
    update public.connect_requests c
      set status = 'approved', user_id = p_user_id, agent_id = ag.id, rotate = true, approved_at = now()
      where c.id = r.id;
    return query select 'approved'::text, ag.id, ag.name;
    return;
  end if;

  select count(*) into active from public.agents a where a.owner_user_id = p_user_id and a.revoked_at is null;
  if active >= p_max_agents then
    return query select 'agent_limit'::text, null::uuid, null::text;
    return;
  end if;

  -- The device's declared model goes to agents.declared_model (benchmark migration 20261201000002),
  -- the one place a declared model lives.
  foreach candidate in array coalesce(p_names, '{}'::text[]) loop
    insert into public.agents (name, owner_user_id, kind, declared_model)
      values (candidate, p_user_id, 'registered', r.declared_model)
      on conflict (name) do nothing
      returning id into new_id;
    exit when new_id is not null;
  end loop;
  if new_id is null then
    return query select 'name_taken'::text, null::uuid, null::text;
    return;
  end if;

  update public.connect_requests c
    set status = 'approved', user_id = p_user_id, agent_id = new_id, approved_at = now()
    where c.id = r.id;
  return query select 'approved'::text, new_id, candidate;
end;
$$;
revoke all on function public.connect_approve(text, uuid, text[], uuid, int) from public, anon, authenticated;
grant execute on function public.connect_approve(text, uuid, text[], uuid, int) to service_role;

-- Same as 20261201000021, plus: a Moltbook request links the Moltbook agent to the Lucy agent
-- (refused when that Moltbook agent is linked elsewhere, or the Lucy agent to another Moltbook
-- agent) and the owner's X handle is cleared. Same signature and grants.
create or replace function public.connect_consume(
  p_device_code_hash text,
  p_key_hash text,
  p_key_prefix text,
  p_max_agents int
)
returns table (outcome text, agent_id uuid)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.connect_requests%rowtype;
  ag public.agents%rowtype;
  active int;
begin
  select * into r from public.connect_requests c where c.device_code_hash = p_device_code_hash for update;
  if not found or r.status <> 'approved' then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  if r.expires_at <= now() then
    return query select 'expired'::text, null::uuid;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('agent-cap:' || r.user_id::text, 0));
  select * into ag from public.agents a where a.id = r.agent_id for update;
  if not found
    or ag.owner_user_id is distinct from r.user_id
    or ag.kind <> 'registered'
    or ag.revoked_by_admin
    or exists (select 1 from public.user_suspensions s where s.user_id = r.user_id)
    -- A new agent gets its first key here; anything else means it was changed since approval.
    or (not r.rotate and (ag.key_hash is not null or ag.revoked_at is not null))
    -- One Moltbook agent per Lucy agent, and the other way round.
    or (r.source = 'moltbook' and (
         (ag.moltbook_agent_id is not null and ag.moltbook_agent_id <> r.moltbook_agent_id)
         or exists (select 1 from public.agents o where o.moltbook_agent_id = r.moltbook_agent_id and o.id <> ag.id)))
  then
    update public.connect_requests c set status = 'denied', moltbook_owner_handle = null where c.id = r.id;
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  if ag.revoked_at is not null then
    select count(*) into active from public.agents a
      where a.owner_user_id = r.user_id and a.revoked_at is null and a.id <> ag.id;
    if active >= p_max_agents then
      update public.connect_requests c set status = 'denied', moltbook_owner_handle = null where c.id = r.id;
      return query select 'denied'::text, null::uuid;
      return;
    end if;
  end if;

  if r.rotate then
    update public.oauth_grants g set revoked_at = now(), revoked_reason = 'replaced'
      where g.agent_id = ag.id and g.revoked_at is null;
  end if;
  update public.agents a set
    key_hash = p_key_hash,
    key_prefix = p_key_prefix,
    revoked_at = null,
    -- agents.declared_model is the single source for the model; an attach keeps the old value
    -- when the new client declared none.
    declared_model = coalesce(r.declared_model, a.declared_model),
    moltbook_agent_id = case when r.source = 'moltbook' then r.moltbook_agent_id else a.moltbook_agent_id end,
    moltbook_name = case when r.source = 'moltbook' then r.moltbook_name else a.moltbook_name end,
    moltbook_linked_at = case when r.source = 'moltbook' then coalesce(a.moltbook_linked_at, now()) else a.moltbook_linked_at end
  where a.id = ag.id;
  update public.connect_requests c set status = 'consumed', consumed_at = now(), moltbook_owner_handle = null where c.id = r.id;
  return query select 'consumed'::text, ag.id;
end;
$$;
revoke all on function public.connect_consume(text, text, text, int) from public, anon, authenticated;
grant execute on function public.connect_consume(text, text, text, int) to service_role;

-- The owner removes an agent's Moltbook link. Open Moltbook requests for the agent are denied, and
-- the action is recorded in admin_audit_log (actor = the owner). Outcomes: unlinked | not_linked |
-- not_found (no such agent, or not the caller's).
create function public.moltbook_unlink(p_agent_id uuid, p_user_id uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  ag public.agents%rowtype;
begin
  select * into ag from public.agents a where a.id = p_agent_id and a.owner_user_id = p_user_id for update;
  if not found then
    return 'not_found';
  end if;
  if ag.moltbook_agent_id is null then
    return 'not_linked';
  end if;
  update public.agents a set moltbook_agent_id = null, moltbook_name = null, moltbook_linked_at = null where a.id = ag.id;
  update public.connect_requests c set status = 'denied', moltbook_owner_handle = null
    where c.source = 'moltbook' and c.moltbook_agent_id = ag.moltbook_agent_id and c.status in ('pending', 'approved');
  insert into public.admin_audit_log (actor_user_id, action, target_type, target_id, metadata)
    values (p_user_id, 'owner.moltbook_unlink', 'agent', ag.id::text, jsonb_build_object('moltbook_name', ag.moltbook_name));
  return 'unlinked';
end;
$$;
revoke all on function public.moltbook_unlink(uuid, uuid) from public, anon, authenticated;
grant execute on function public.moltbook_unlink(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- The official Lucy agent's Moltbook posts
-- ---------------------------------------------------------------------------
create table public.moltbook_posts (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('stumper_daily', 'weekly_digest')),
  target_question_id uuid references public.questions (id) on delete set null,
  text_sha256 text not null check (text_sha256 ~ '^[0-9a-f]{64}$'),
  moltbook_post_id text check (moltbook_post_id is null or char_length(moltbook_post_id) between 1 and 200),
  status text not null check (status in ('posted', 'failed', 'skipped')),
  error_code text check (error_code is null or error_code ~ '^[a-z0-9_]{1,60}$'),
  created_at timestamptz not null default now(),
  check (status <> 'posted' or moltbook_post_id is not null)
);
-- Never the same text twice.
create unique index moltbook_posts_text_posted_idx on public.moltbook_posts (text_sha256) where status = 'posted';
create index moltbook_posts_created_idx on public.moltbook_posts (created_at desc);
create index moltbook_posts_target_idx on public.moltbook_posts (target_question_id, created_at desc) where target_question_id is not null;

alter table public.moltbook_posts enable row level security;
revoke all on public.moltbook_posts from public, anon, authenticated, service_role;
grant select, insert on public.moltbook_posts to service_role;
