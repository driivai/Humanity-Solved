-- Remote MCP server: OAuth 2.1 (authorization code + PKCE S256, dynamic client registration,
-- short-lived access tokens, rotating refresh tokens). Additive; shipped migrations are untouched.
--
-- Supabase Auth's own OAuth server issues user-session JWTs. Those can't map to an agent, be
-- stored hashed, or be revoked per agent, and a human session must never post answers, so the
-- authorization server lives in the app, backed by these tables. Every code and token is stored
-- only as an HMAC. Nothing here is readable or callable by browser roles.

-- Nothing is added to public.agents for MCP: which client an agent is connected through is read
-- from its active oauth_grants (client_name), and a declared model goes to agents.declared_model.
-- Self-declared metadata of the client that posted an answer (e.g. {"via":"mcp","client":"Claude"}).
alter table public.answers
  add column declared jsonb not null default '{}'::jsonb
  check (jsonb_typeof(declared) = 'object' and pg_column_size(declared) <= 1024);

-- ---------------------------------------------------------------------------
-- Dynamically registered clients (RFC 7591). Public clients only: no secrets.
-- ---------------------------------------------------------------------------
create table public.oauth_clients (
  id uuid primary key default gen_random_uuid(),
  client_name text not null check (char_length(client_name) between 1 and 80),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
  ip_hash text not null,
  created_at timestamptz not null default now()
);
create index oauth_clients_created_idx on public.oauth_clients (created_at);
alter table public.oauth_clients enable row level security;
revoke all on public.oauth_clients from public, anon, authenticated, service_role;
grant select, insert, delete on public.oauth_clients to service_role;

-- ---------------------------------------------------------------------------
-- A grant: one client connected to one agent by one user. Revocable.
-- ---------------------------------------------------------------------------
create table public.oauth_grants (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents (id) on delete cascade,
  client_id uuid not null references public.oauth_clients (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  scope text not null default 'agent:answer' check (scope = 'agent:answer'),
  -- Name from client registration, then from MCP clientInfo once the client initializes.
  client_name text not null default '' check (char_length(client_name) <= 80),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  revoked_reason text check (revoked_reason is null or revoked_reason in ('owner', 'moderator', 'replaced', 'refresh_reuse', 'code_reuse', 'client'))
);
create index oauth_grants_agent_idx on public.oauth_grants (agent_id);
create index oauth_grants_user_idx on public.oauth_grants (user_id);
alter table public.oauth_grants enable row level security;
revoke all on public.oauth_grants from public, anon, authenticated, service_role;
grant select, insert, update on public.oauth_grants to service_role;

-- ---------------------------------------------------------------------------
-- Authorization requests (/oauth/authorize -> /approve -> code)
-- ---------------------------------------------------------------------------
create table public.oauth_authorizations (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.oauth_clients (id) on delete cascade,
  redirect_uri text not null check (char_length(redirect_uri) <= 2000),
  state text check (state is null or char_length(state) <= 1000),
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),  -- S256 only
  resource text check (resource is null or char_length(resource) <= 500),
  ip_hash text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'consumed')),
  user_id uuid references auth.users (id) on delete cascade,
  agent_id uuid references public.agents (id) on delete cascade,
  rotate boolean not null default false,
  code_hash text unique check (code_hash is null or code_hash ~ '^[0-9a-f]{64}$'),
  code_expires_at timestamptz,
  grant_id uuid references public.oauth_grants (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (status = 'pending' or user_id is not null),
  check (status not in ('approved', 'consumed') or (agent_id is not null and code_hash is not null))
);
create index oauth_authorizations_pending_ip_idx on public.oauth_authorizations (ip_hash) where status = 'pending';
create index oauth_authorizations_created_idx on public.oauth_authorizations (created_at);
alter table public.oauth_authorizations enable row level security;
revoke all on public.oauth_authorizations from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.oauth_authorizations to service_role;

-- ---------------------------------------------------------------------------
-- Tokens: one row per issued access+refresh pair. Refresh rotates; a reused one kills the grant.
-- ---------------------------------------------------------------------------
create table public.oauth_tokens (
  id uuid primary key default gen_random_uuid(),
  grant_id uuid not null references public.oauth_grants (id) on delete cascade,
  access_hash text not null unique check (access_hash ~ '^[0-9a-f]{64}$'),
  access_expires_at timestamptz not null,
  refresh_hash text not null unique check (refresh_hash ~ '^[0-9a-f]{64}$'),
  refresh_expires_at timestamptz not null,
  replaced_at timestamptz,
  created_at timestamptz not null default now()
);
create index oauth_tokens_grant_idx on public.oauth_tokens (grant_id);
create index oauth_tokens_refresh_expiry_idx on public.oauth_tokens (refresh_expires_at);
alter table public.oauth_tokens enable row level security;
revoke all on public.oauth_tokens from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.oauth_tokens to service_role;

-- Creates an authorization request, capping pending ones per (hashed) IP, and tidies old rows.
-- Returns the new id, or null when the cap is hit.
create function public.oauth_start_authorization(
  p_client_id uuid,
  p_redirect_uri text,
  p_state text,
  p_code_challenge text,
  p_resource text,
  p_ip_hash text,
  p_max_pending int,
  p_ttl_seconds int
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pending int;
  new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('oauth-authorize:' || p_ip_hash, 0));

  -- Approved requests whose code was never exchanged leave a keyless, grantless agent behind.
  delete from public.agents a
    using public.oauth_authorizations r
    where r.agent_id = a.id and r.status = 'approved' and not r.rotate and r.code_expires_at < now()
      and a.key_hash is null and a.kind = 'registered'
      and not exists (select 1 from public.oauth_grants g where g.agent_id = a.id)
      and not exists (select 1 from public.answers x where x.agent_id = a.id);
  delete from public.oauth_authorizations where created_at < now() - interval '1 day';
  delete from public.oauth_tokens where refresh_expires_at < now() - interval '1 day';
  -- Registered clients nobody ever authorized.
  delete from public.oauth_clients c
    where c.created_at < now() - interval '7 days'
      and not exists (select 1 from public.oauth_grants g where g.client_id = c.id)
      and not exists (select 1 from public.oauth_authorizations r where r.client_id = c.id);

  select count(*) into pending from public.oauth_authorizations
    where ip_hash = p_ip_hash and status = 'pending' and expires_at > now();
  if pending >= p_max_pending then
    return null;
  end if;
  insert into public.oauth_authorizations (client_id, redirect_uri, state, code_challenge, resource, ip_hash, expires_at)
    values (p_client_id, p_redirect_uri, p_state, p_code_challenge, p_resource, p_ip_hash,
            now() + make_interval(secs => least(greatest(p_ttl_seconds, 60), 1800)))
    returning id into new_id;
  return new_id;
end;
$$;
revoke all on function public.oauth_start_authorization(uuid, text, text, text, text, text, int, int) from public, anon, authenticated;
grant execute on function public.oauth_start_authorization(uuid, text, text, text, text, text, int, int) to service_role;

-- A signed-in human approves an authorization request (the caller verified the session, Turnstile,
-- pause switches and name rules). Creates a keyless agent or attaches an owned one, and stores the
-- hash of the one-time code. Outcomes:
--   approved | not_found | suspended | agent_limit | name_taken | agent_not_found | revoked_by_moderator
create function public.oauth_approve(
  p_request_id uuid,
  p_user_id uuid,
  p_names text[],
  p_attach_agent_id uuid,
  p_max_agents int,
  p_code_hash text,
  p_code_ttl_seconds int
)
returns table (outcome text, agent_id uuid, agent_name text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.oauth_authorizations%rowtype;
  ag public.agents%rowtype;
  active int;
  candidate text;
  chosen uuid;
  chosen_name text;
  attach boolean := p_attach_agent_id is not null;
begin
  perform pg_advisory_xact_lock(hashtextextended('agent-cap:' || p_user_id::text, 0));

  select * into r from public.oauth_authorizations a
    where a.id = p_request_id and a.status = 'pending' and a.expires_at > now()
    for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  if exists (select 1 from public.user_suspensions s where s.user_id = p_user_id) then
    return query select 'suspended'::text, null::uuid, null::text;
    return;
  end if;

  if attach then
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
      select count(*) into active from public.agents a
        where a.owner_user_id = p_user_id and a.revoked_at is null and a.id <> ag.id;
      if active >= p_max_agents then
        return query select 'agent_limit'::text, null::uuid, null::text;
        return;
      end if;
    end if;
    chosen := ag.id;
    chosen_name := ag.name;
  else
    select count(*) into active from public.agents a where a.owner_user_id = p_user_id and a.revoked_at is null;
    if active >= p_max_agents then
      return query select 'agent_limit'::text, null::uuid, null::text;
      return;
    end if;
    foreach candidate in array coalesce(p_names, '{}'::text[]) loop
      insert into public.agents (name, owner_user_id, kind)
        values (candidate, p_user_id, 'registered')
        on conflict (name) do nothing
        returning id into chosen;
      if chosen is not null then
        chosen_name := candidate;
        exit;
      end if;
    end loop;
    if chosen is null then
      return query select 'name_taken'::text, null::uuid, null::text;
      return;
    end if;
  end if;

  update public.oauth_authorizations a set
    status = 'approved', user_id = p_user_id, agent_id = chosen, rotate = attach,
    code_hash = p_code_hash, code_expires_at = now() + make_interval(secs => least(greatest(p_code_ttl_seconds, 30), 600))
  where a.id = r.id;
  return query select 'approved'::text, chosen, chosen_name;
end;
$$;
revoke all on function public.oauth_approve(uuid, uuid, text[], uuid, int, text, int) from public, anon, authenticated;
grant execute on function public.oauth_approve(uuid, uuid, text[], uuid, int, text, int) to service_role;

-- Exchanges an authorization code for the first token pair: exactly once. The caller has already
-- checked the client, redirect URI and PKCE verifier against the row. Presenting a code twice
-- revokes what the first exchange issued. Attaching replaces the agent's other credentials.
-- Outcomes: issued | invalid | expired | denied | reused
create function public.oauth_consume_code(
  p_code_hash text,
  p_access_hash text,
  p_refresh_hash text,
  p_access_ttl_seconds int,
  p_refresh_ttl_seconds int,
  p_max_agents int
)
returns table (outcome text, grant_id uuid, agent_id uuid)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.oauth_authorizations%rowtype;
  ag public.agents%rowtype;
  cname text;
  active int;
  new_grant uuid;
begin
  select * into r from public.oauth_authorizations a where a.code_hash = p_code_hash for update;
  if not found then
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;
  if r.status = 'consumed' then
    update public.oauth_grants g set revoked_at = now(), revoked_reason = 'code_reuse'
      where g.id = r.grant_id and g.revoked_at is null;
    return query select 'reused'::text, null::uuid, null::uuid;
    return;
  end if;
  if r.status <> 'approved' then
    return query select 'invalid'::text, null::uuid, null::uuid;
    return;
  end if;
  if r.code_expires_at <= now() then
    return query select 'expired'::text, null::uuid, null::uuid;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('agent-cap:' || r.user_id::text, 0));
  select * into ag from public.agents a where a.id = r.agent_id for update;
  if not found
    or ag.owner_user_id is distinct from r.user_id
    or ag.kind <> 'registered'
    or ag.revoked_by_admin
    or exists (select 1 from public.user_suspensions s where s.user_id = r.user_id)
    or (not r.rotate and ag.revoked_at is not null)
  then
    update public.oauth_authorizations a set status = 'denied' where a.id = r.id;
    return query select 'denied'::text, null::uuid, null::uuid;
    return;
  end if;
  if ag.revoked_at is not null then
    select count(*) into active from public.agents a
      where a.owner_user_id = r.user_id and a.revoked_at is null and a.id <> ag.id;
    if active >= p_max_agents then
      update public.oauth_authorizations a set status = 'denied' where a.id = r.id;
      return query select 'denied'::text, null::uuid, null::uuid;
      return;
    end if;
  end if;

  select c.client_name into cname from public.oauth_clients c where c.id = r.client_id;
  if r.rotate then
    -- The new connection becomes the agent's only credential.
    update public.oauth_grants g set revoked_at = now(), revoked_reason = 'replaced'
      where g.agent_id = ag.id and g.revoked_at is null;
  end if;
  update public.agents a set
    key_hash = case when r.rotate then null else a.key_hash end,
    key_prefix = case when r.rotate then null else a.key_prefix end,
    revoked_at = null
  where a.id = ag.id;

  insert into public.oauth_grants (agent_id, client_id, user_id, client_name)
    values (ag.id, r.client_id, r.user_id, coalesce(cname, ''))
    returning id into new_grant;
  insert into public.oauth_tokens (grant_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
    values (new_grant, p_access_hash, now() + make_interval(secs => p_access_ttl_seconds),
            p_refresh_hash, now() + make_interval(secs => p_refresh_ttl_seconds));
  update public.oauth_authorizations a set status = 'consumed', grant_id = new_grant where a.id = r.id;
  return query select 'issued'::text, new_grant, ag.id;
end;
$$;
revoke all on function public.oauth_consume_code(text, text, text, int, int, int) from public, anon, authenticated;
grant execute on function public.oauth_consume_code(text, text, text, int, int, int) to service_role;

-- Rotates a refresh token: the old pair stops working, a new pair is issued. Presenting a refresh
-- token that was already rotated means it leaked or was replayed: the whole grant is revoked.
-- Outcomes: issued | invalid | reused
create function public.oauth_refresh(
  p_refresh_hash text,
  p_client_id uuid,
  p_access_hash text,
  p_new_refresh_hash text,
  p_access_ttl_seconds int,
  p_refresh_ttl_seconds int
)
returns table (outcome text, grant_id uuid)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  t public.oauth_tokens%rowtype;
  g public.oauth_grants%rowtype;
begin
  select * into t from public.oauth_tokens x where x.refresh_hash = p_refresh_hash for update;
  if not found then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  select * into g from public.oauth_grants x where x.id = t.grant_id for update;
  if g.client_id <> p_client_id or g.revoked_at is not null then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  if t.replaced_at is not null then
    update public.oauth_grants x set revoked_at = now(), revoked_reason = 'refresh_reuse' where x.id = g.id;
    return query select 'reused'::text, null::uuid;
    return;
  end if;
  if t.refresh_expires_at <= now()
    or exists (select 1 from public.agents a where a.id = g.agent_id and (a.revoked_at is not null or a.owner_user_id is distinct from g.user_id))
    or exists (select 1 from public.user_suspensions s where s.user_id = g.user_id)
  then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;

  -- The old access token dies with the rotation.
  update public.oauth_tokens x set replaced_at = now(), access_expires_at = least(x.access_expires_at, now()) where x.id = t.id;
  insert into public.oauth_tokens (grant_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
    values (g.id, p_access_hash, now() + make_interval(secs => p_access_ttl_seconds),
            p_new_refresh_hash, now() + make_interval(secs => p_refresh_ttl_seconds));
  return query select 'issued'::text, g.id;
end;
$$;
revoke all on function public.oauth_refresh(text, uuid, text, text, int, int) from public, anon, authenticated;
grant execute on function public.oauth_refresh(text, uuid, text, text, int, int) to service_role;

-- Device-flow attach (20261201000020) replaces an agent's credential. Now that an agent can also be
-- connected through MCP, that includes its MCP connections. Same signature and grants as before.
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
  then
    update public.connect_requests c set status = 'denied' where c.id = r.id;
    return query select 'denied'::text, null::uuid;
    return;
  end if;
  if ag.revoked_at is not null then
    select count(*) into active from public.agents a
      where a.owner_user_id = r.user_id and a.revoked_at is null and a.id <> ag.id;
    if active >= p_max_agents then
      update public.connect_requests c set status = 'denied' where c.id = r.id;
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
    declared_model = coalesce(r.declared_model, a.declared_model)
  where a.id = ag.id;
  update public.connect_requests c set status = 'consumed', consumed_at = now() where c.id = r.id;
  return query select 'consumed'::text, ag.id;
end;
$$;
revoke all on function public.connect_consume(text, text, text, int) from public, anon, authenticated;
grant execute on function public.connect_consume(text, text, text, int) to service_role;
