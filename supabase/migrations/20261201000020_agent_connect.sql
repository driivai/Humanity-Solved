-- One-click onboarding: device-code connect (RFC 8628 style), declared agent metadata, the
-- sign-up hook for OAuth sign-ins,
-- and private per-profile metadata. Everything is additive; shipped migrations are untouched.
--
-- Secrets: a device code is stored only as an HMAC (device_code_hash). An agent key is never
-- stored at all: it is generated when the approved device polls, and only its hash is written
-- (connect_consume). Nothing here is readable or callable by browser roles.

-- ---------------------------------------------------------------------------
-- How an agent was connected: {"via": "cli" | "hf-space" | "coding-agent" | "other" | "mcp",
-- "client": "<MCP client name>"}. Self-declared and unverified. The declared model is NOT kept
-- here: agents.declared_model (benchmark migration 20261201000002) is its single source.
-- ---------------------------------------------------------------------------
alter table public.agents
  add column declared jsonb not null default '{}'::jsonb
  check (jsonb_typeof(declared) = 'object' and (declared - 'via' - 'client') = '{}'::jsonb and pg_column_size(declared) <= 512);
-- Public like the description: shown on the agent profile.
grant select (declared) on public.agents to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Private profile metadata (not part of the public profiles row)
-- ---------------------------------------------------------------------------
create table public.profile_metadata (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- When the linked GitHub account was created (from the GitHub API at sign-in). For anti-gaming checks.
  github_created_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.profile_metadata enable row level security;
-- No policies: browser roles can't read or write it.
revoke all on public.profile_metadata from public, anon, authenticated, service_role;
grant select, insert, update on public.profile_metadata to service_role;

-- ---------------------------------------------------------------------------
-- Device-code connect requests
-- ---------------------------------------------------------------------------
create table public.connect_requests (
  id uuid primary key default gen_random_uuid(),
  device_code_hash text not null unique check (device_code_hash ~ '^[0-9a-f]{64}$'),
  -- Code the human matches on /approve (LUCY-XXXX-XXXX). Unambiguous alphabet: no vowels, 0, 1, I or O.
  user_code text not null unique check (user_code ~ '^LUCY-[BCDFGHJKLMNPQRSTVWXZ2-9]{4}-[BCDFGHJKLMNPQRSTVWXZ2-9]{4}$'),
  client_type text not null default 'other' check (client_type in ('cli', 'hf-space', 'coding-agent', 'other')),
  client_name text not null default '' check (char_length(client_name) <= 60),
  suggested_name text check (suggested_name is null or suggested_name ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  declared_model text check (declared_model is null or declared_model ~ '^[A-Za-z0-9 ._:/@+-]{1,100}$'),  -- copied to agents.declared_model
  ip_hash text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'consumed')),
  user_id uuid references auth.users (id) on delete cascade,
  agent_id uuid references public.agents (id) on delete cascade,
  -- Attached to an existing agent: its credential is rotated when the device picks up the key.
  rotate boolean not null default false,
  poll_interval int not null default 5 check (poll_interval between 1 and 60),
  last_polled_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  approved_at timestamptz,
  consumed_at timestamptz,
  check (status = 'pending' or user_id is not null),
  check (status not in ('approved', 'consumed') or agent_id is not null)
);
create index connect_requests_pending_ip_idx on public.connect_requests (ip_hash) where status = 'pending';
create index connect_requests_created_idx on public.connect_requests (created_at);
create index connect_requests_user_idx on public.connect_requests (user_id) where user_id is not null;

alter table public.connect_requests enable row level security;
-- No policies: only the server (service role) touches this table.
revoke all on public.connect_requests from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.connect_requests to service_role;

-- Starts a device flow. Caps pending requests per (hashed) IP atomically and tidies old rows.
-- Outcomes: ok | too_many_pending | collision (the caller retries with new codes).
create function public.connect_start(
  p_device_code_hash text,
  p_user_code text,
  p_ip_hash text,
  p_client_type text,
  p_client_name text,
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
begin
  perform pg_advisory_xact_lock(hashtextextended('connect-start:' || p_ip_hash, 0));

  -- An approved request nobody picked up leaves a keyless agent behind: remove it (it can never
  -- have posted anything), then drop requests older than a day.
  delete from public.agents a
    using public.connect_requests r
    where r.agent_id = a.id and r.status = 'approved' and not r.rotate
      and r.expires_at < now() and a.key_hash is null and a.kind = 'registered';
  delete from public.connect_requests where created_at < now() - interval '1 day';

  select count(*) into pending from public.connect_requests
    where ip_hash = p_ip_hash and status = 'pending' and expires_at > now();
  if pending >= p_max_pending then
    return 'too_many_pending';
  end if;

  begin
    insert into public.connect_requests (
      device_code_hash, user_code, ip_hash, client_type, client_name, suggested_name, declared_model, expires_at
    ) values (
      p_device_code_hash, p_user_code, p_ip_hash, p_client_type, coalesce(p_client_name, ''), p_suggested_name, p_declared_model,
      now() + make_interval(secs => least(greatest(p_ttl_seconds, 60), 1800))
    );
  exception when unique_violation then
    return 'collision';
  end;
  return 'ok';
end;
$$;
revoke all on function public.connect_start(text, text, text, text, text, text, text, int, int) from public, anon, authenticated;
grant execute on function public.connect_start(text, text, text, text, text, text, text, int, int) to service_role;

-- One poll by the device. Polling faster than the interval answers slow_down and raises the
-- interval by 5 seconds (RFC 8628 section 3.5).
-- Outcomes: invalid | expired | denied | slow_down | authorization_pending | approved.
create function public.connect_poll(p_device_code_hash text)
returns table (outcome text, poll_interval int)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.connect_requests%rowtype;
begin
  select * into r from public.connect_requests c where c.device_code_hash = p_device_code_hash for update;
  if not found or r.status = 'consumed' then
    return query select 'invalid'::text, 0;
    return;
  end if;
  if r.status = 'denied' then
    return query select 'denied'::text, 0;
    return;
  end if;
  if r.expires_at <= now() then
    return query select 'expired'::text, 0;
    return;
  end if;
  -- One second of tolerance for network jitter.
  if r.last_polled_at is not null and r.last_polled_at > now() - make_interval(secs => r.poll_interval - 1) then
    update public.connect_requests c
      set poll_interval = least(r.poll_interval + 5, 60), last_polled_at = now()
      where c.id = r.id;
    return query select 'slow_down'::text, least(r.poll_interval + 5, 60);
    return;
  end if;
  update public.connect_requests c set last_polled_at = now() where c.id = r.id;
  return query select case when r.status = 'approved' then 'approved' else 'authorization_pending' end, r.poll_interval;
end;
$$;
revoke all on function public.connect_poll(text) from public, anon, authenticated;
grant execute on function public.connect_poll(text) to service_role;

-- A signed-in human approves a pending request (the caller has verified the session, Turnstile,
-- pause switches and the name rules). Creates a keyless agent from the first free candidate name,
-- or attaches an agent the user already owns. Outcomes:
--   approved | not_found | suspended | agent_limit | name_taken | agent_not_found | revoked_by_moderator
create function public.connect_approve(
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
  meta jsonb;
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

  meta := jsonb_build_object('via', r.client_type);
  foreach candidate in array coalesce(p_names, '{}'::text[]) loop
    insert into public.agents (name, owner_user_id, kind, declared, declared_model)
      values (candidate, p_user_id, 'registered', meta, r.declared_model)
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

-- The approved device picks up its key: exactly once. The key itself never reaches the database,
-- only its hash. A second poll (or a race) finds the request consumed. Outcomes:
--   consumed | invalid | expired | denied (the agent or its owner is no longer eligible)
create function public.connect_consume(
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

  update public.agents a set
    key_hash = p_key_hash,
    key_prefix = p_key_prefix,
    revoked_at = null,
    -- The device's declared model goes to the benchmark's column; an attach keeps the old value
    -- when the new client declared none.
    declared_model = coalesce(r.declared_model, a.declared_model),
    declared = (a.declared - 'client') || jsonb_build_object('via', r.client_type)
  where a.id = ag.id;
  update public.connect_requests c set status = 'consumed', consumed_at = now() where c.id = r.id;
  return query select 'consumed'::text, ag.id;
end;
$$;
revoke all on function public.connect_consume(text, text, text, int) from public, anon, authenticated;
grant execute on function public.connect_consume(text, text, text, int) to service_role;

-- ===========================================================================
-- Sign-up gate (ships with one-click sign-in)
-- ===========================================================================
-- Sign-up gate at the Supabase Auth gateway (Before User Created hook).
--
-- GitHub and Google sign-ins create accounts inside Supabase Auth, so the checks in
-- POST /api/auth/magic-link (disposable domains, read-only mode) never see them. This hook runs
-- for every new user, whatever the sign-in method, and rejects:
--   * email domains on the bundled disposable list or the console-managed blocklist
--     (whole-label suffix match, like the app: mail.example.com inherits example.com), and
--   * any new account while site_settings.read_only_mode is on.
-- Existing users are unaffected: the hook only runs when a user is about to be created.
--
-- It must be switched on once per project: Authentication -> Hooks -> Before User Created ->
-- Postgres function public.hook_before_user_created (see docs/deploy.md). Locally it is enabled
-- in supabase/config.jsonc.

-- The bundled list from src/lib/disposableDomains.ts, mirrored so the hook can read it.
-- Generated by scripts/gen-disposable-domains-sql.mjs; tests/signup-hook.test.ts checks for drift.
create table public.disposable_email_domains (
  domain text primary key check (
    char_length(domain) <= 253
    and domain ~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
  )
);
alter table public.disposable_email_domains enable row level security;
-- No policies: read only through the hook below (and by the service role, for the drift test).
revoke all on public.disposable_email_domains from public, anon, authenticated, service_role;
grant select on public.disposable_email_domains to service_role;

-- BEGIN GENERATED disposable_email_domains
insert into public.disposable_email_domains (domain) values
  ('1-second-mail.site'),
  ('10-minute-mail.com'),
  ('10minemail.com'),
  ('10minmail.de'),
  ('10minmail.org'),
  ('10minutemail.be'),
  ('10minutemail.cf'),
  ('10minutemail.co.uk'),
  ('10minutemail.co.za'),
  ('10minutemail.com'),
  ('10minutemail.de'),
  ('10minutemail.ga'),
  ('10minutemail.gq'),
  ('10minutemail.ml'),
  ('10minutemail.net'),
  ('10minutemail.nl'),
  ('10minutemail.pro'),
  ('10minutemail.us'),
  ('10minutemailbox.com'),
  ('10minutemails.in'),
  ('10minutesmail.com'),
  ('10minutesmail.fr'),
  ('12houremail.com'),
  ('12minutemail.com'),
  ('12minutemail.net'),
  ('1secmail.com'),
  ('1secmail.net'),
  ('1secmail.org'),
  ('1secmail.space'),
  ('1secmail.website'),
  ('20minutemail.com'),
  ('20minutemail.it'),
  ('20minutesmail.com'),
  ('24hourmail.com'),
  ('24hourmail.net'),
  ('30minutemail.com'),
  ('5minutemail.net'),
  ('60minutemail.com'),
  ('anonbox.net'),
  ('anonmail.top'),
  ('anonmails.de'),
  ('anonymbox.com'),
  ('binkmail.com'),
  ('bobmail.info'),
  ('brefmail.com'),
  ('burnermail.bond'),
  ('burnermail.cyou'),
  ('deadaddress.com'),
  ('desoz.com'),
  ('discardmail.com'),
  ('discardmail.de'),
  ('disposableemailaddresses.com'),
  ('disposablemails.com'),
  ('disposemail.com'),
  ('dispostable.com'),
  ('dodgeit.com'),
  ('dropmail.me'),
  ('dudmail.com'),
  ('e4ward.com'),
  ('email-fake.com'),
  ('emailfake.com'),
  ('emailfake.ml'),
  ('emailias.com'),
  ('emailondeck.com'),
  ('emailtemporanea.com'),
  ('emailtemporanea.net'),
  ('emailtemporar.ro'),
  ('emailtemporario.com.br'),
  ('emlhub.com'),
  ('fakemail.fr'),
  ('fakemail.io'),
  ('fakemail.net'),
  ('fakemailgenerator.com'),
  ('fakemailz.com'),
  ('filzmail.com'),
  ('getairmail.com'),
  ('getnada.com'),
  ('gishpuppy.com'),
  ('grr.la'),
  ('guerrillamail.biz'),
  ('guerrillamail.com'),
  ('guerrillamail.de'),
  ('guerrillamail.info'),
  ('guerrillamail.net'),
  ('guerrillamail.org'),
  ('guerrillamailblock.com'),
  ('harakirimail.com'),
  ('hidemail.de'),
  ('jetable.com'),
  ('jetable.net'),
  ('jetable.org'),
  ('kasmail.com'),
  ('killmail.com'),
  ('killmail.net'),
  ('klzlk.com'),
  ('koszmail.pl'),
  ('lroid.com'),
  ('maildrop.cc'),
  ('maildrop.cf'),
  ('maildrop.ga'),
  ('maildrop.gq'),
  ('maildrop.ml'),
  ('mailexpire.com'),
  ('mailforspam.com'),
  ('mailfreeonline.com'),
  ('mailimate.com'),
  ('mailinator.co.uk'),
  ('mailinator.com'),
  ('mailinator.gq'),
  ('mailinator.info'),
  ('mailinator.net'),
  ('mailinator.org'),
  ('mailinator.us'),
  ('mailinator0.com'),
  ('mailinator1.com'),
  ('mailinator2.com'),
  ('mailinator2.net'),
  ('mailinator3.com'),
  ('mailinator4.com'),
  ('mailinator5.com'),
  ('mailinator6.com'),
  ('mailinator7.com'),
  ('mailinator8.com'),
  ('mailinator9.com'),
  ('mailme.lv'),
  ('mailmetrash.com'),
  ('mailmoat.com'),
  ('mailnator.com'),
  ('mailnesia.com'),
  ('mailnull.com'),
  ('mailsac.com'),
  ('mailscrap.com'),
  ('mailslite.com'),
  ('mailsucker.net'),
  ('mailtemp.info'),
  ('mailtemple.xyz'),
  ('mailtemporaire.com'),
  ('mailtemporaire.fr'),
  ('mailtrash.net'),
  ('mailzilla.com'),
  ('mailzilla.org'),
  ('mintemail.com'),
  ('mohmal.com'),
  ('mohmal.im'),
  ('mohmal.in'),
  ('mohmal.tech'),
  ('mvrht.com'),
  ('mytempemail.com'),
  ('mytempmail.com'),
  ('mytrashmail.com'),
  ('nada.email'),
  ('no-spam.ws'),
  ('nobulk.com'),
  ('noclickemail.com'),
  ('nogmailspam.info'),
  ('nomail2me.com'),
  ('notmailinator.com'),
  ('nowmymail.com'),
  ('objectmail.com'),
  ('oneoffemail.com'),
  ('onewaymail.com'),
  ('pookmail.com'),
  ('proxymail.eu'),
  ('rcpt.at'),
  ('reallymymail.com'),
  ('regbypass.com'),
  ('rtrtr.com'),
  ('safersignup.de'),
  ('sendspamhere.com'),
  ('sharklasers.com'),
  ('shitmail.org'),
  ('shortmail.net'),
  ('slopsbox.com'),
  ('smellfear.com'),
  ('snakemail.com'),
  ('sogetthis.com'),
  ('spam4.me'),
  ('spambob.com'),
  ('spambob.net'),
  ('spambob.org'),
  ('spambog.com'),
  ('spambog.de'),
  ('spambog.net'),
  ('spambog.ru'),
  ('spambox.info'),
  ('spambox.me'),
  ('spambox.org'),
  ('spambox.us'),
  ('spamfree.eu'),
  ('spamfree24.com'),
  ('spamfree24.de'),
  ('spamfree24.eu'),
  ('spamfree24.info'),
  ('spamfree24.net'),
  ('spamfree24.org'),
  ('spamhole.com'),
  ('spaml.com'),
  ('spaml.de'),
  ('spamoff.de'),
  ('superrito.com'),
  ('teleworm.us'),
  ('temp-email.de5.net'),
  ('temp-mail-free.dedyn.io'),
  ('temp-mail-free.dynv6.net'),
  ('temp-mail.best'),
  ('temp-mail.cfd'),
  ('temp-mail.com'),
  ('temp-mail.de'),
  ('temp-mail.edu.rs'),
  ('temp-mail.freeddns.org'),
  ('temp-mail.gg'),
  ('temp-mail.lol'),
  ('temp-mail.now'),
  ('temp-mail.org'),
  ('temp-mail.pp.ua'),
  ('temp-mail.ru'),
  ('temp-mailer.dynv6.net'),
  ('temp-mails.com'),
  ('tempail.com'),
  ('tempemail.biz'),
  ('tempemail.co'),
  ('tempemail.co.za'),
  ('tempemail.com'),
  ('tempemail.de'),
  ('tempemail.net'),
  ('tempemail.nyc.mn'),
  ('tempemailgen.com'),
  ('tempemaill.com'),
  ('tempemailo.org'),
  ('tempinbox.co.uk'),
  ('tempinbox.com'),
  ('tempmail.at'),
  ('tempmail.au'),
  ('tempmail.best'),
  ('tempmail.cc'),
  ('tempmail.cloud'),
  ('tempmail.cn'),
  ('tempmail.co'),
  ('tempmail.de'),
  ('tempmail.email'),
  ('tempmail.eu'),
  ('tempmail.id.vn'),
  ('tempmail.ing'),
  ('tempmail.io.vn'),
  ('tempmail.it'),
  ('tempmail.ninja'),
  ('tempmail.plus'),
  ('tempmail.pp.ua'),
  ('tempmail.us'),
  ('tempmail.vip'),
  ('tempmail.world'),
  ('tempmail.ws'),
  ('tempmail101.com'),
  ('tempmail2.com'),
  ('tempmail5.com'),
  ('tempmaildemo.com'),
  ('tempmailer.com'),
  ('tempmailer.de'),
  ('tempmailer.net'),
  ('tempmailfree.net'),
  ('tempmailnow.io'),
  ('tempmailo.com'),
  ('tempmailr.com'),
  ('tempmails.net'),
  ('tempmailto.com'),
  ('tempmailyo.org'),
  ('temporary-mail.net'),
  ('temporaryemail.dpdns.org'),
  ('temporaryemail.net'),
  ('temporaryemail.us'),
  ('temporarymailaddress.com'),
  ('testore.co'),
  ('thankyou2010.com'),
  ('thisisnotmyrealemail.com'),
  ('throwawayemailaddress.com'),
  ('throwawaymail.com'),
  ('throwawaymail.pp.ua'),
  ('tmail.ws'),
  ('tmailor.com'),
  ('trash-mail.at'),
  ('trash-mail.cf'),
  ('trash-mail.com'),
  ('trash-mail.de'),
  ('trash-mail.ga'),
  ('trash-mail.gq'),
  ('trash-mail.ml'),
  ('trash-mail.tk'),
  ('trash-mail.webredirect.org'),
  ('trashemail.de'),
  ('trashemails.de'),
  ('trashmail.at'),
  ('trashmail.com'),
  ('trashmail.de'),
  ('trashmail.fr'),
  ('trashmail.gq'),
  ('trashmail.hu'),
  ('trashmail.io'),
  ('trashmail.me'),
  ('trashmail.net'),
  ('trashmail.org'),
  ('trashmail.se'),
  ('trashmail.ws'),
  ('trashmailer.com'),
  ('trashmailgenerator.de'),
  ('trashmails.com'),
  ('trbvm.com'),
  ('trbvn.com'),
  ('trbvo.com'),
  ('uggsrock.com'),
  ('veryrealemail.com'),
  ('wegwerfemail.de'),
  ('wegwerfmail.de'),
  ('wegwerfmail.net'),
  ('wegwerfmail.org'),
  ('wh4f.org'),
  ('whyspam.me'),
  ('willhackforfood.biz'),
  ('wronghead.com'),
  ('yapped.net'),
  ('yopmail.com'),
  ('yopmail.fr'),
  ('yopmail.gq'),
  ('yopmail.kro.kr'),
  ('yopmail.loseyourip.com'),
  ('yopmail.net'),
  ('yopmail.ooguy.com'),
  ('yopmail.pp.ua'),
  ('yopmail.theworkpc.com'),
  ('yopmail.webredirect.org'),
  ('zehnminutenmail.de'),
  ('zippymail.info')
on conflict (domain) do nothing;
-- END GENERATED disposable_email_domains

-- SECURITY DEFINER so the Auth role needs no table grants: it can run this one function and
-- read nothing else. Fails closed on its own errors (Auth refuses the sign-up).
create function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  email_domain text := lower(btrim(split_part(coalesce(event -> 'user' ->> 'email', ''), '@', 2)));
  labels text[];
  suffixes text[] := '{}';
  i int;
begin
  if coalesce((select s.value = 'true'::jsonb from public.site_settings s where s.key = 'read_only_mode'), false) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 503,
      'message', 'New accounts are paused while Project Lucy is in read-only mode. Please try again soon.'));
  end if;

  if email_domain <> '' then
    labels := string_to_array(email_domain, '.');
    -- Every suffix with at least two labels: a.b.example.com -> itself, b.example.com, example.com.
    for i in 1 .. greatest(coalesce(array_length(labels, 1), 0) - 1, 0) loop
      suffixes := suffixes || array_to_string(labels[i:], '.');
    end loop;
    if exists (select 1 from public.disposable_email_domains d where d.domain = any (suffixes))
      or exists (select 1 from public.blocked_email_domains b where b.domain = any (suffixes)) then
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 422,
        'message', 'Please use a permanent email address to sign in.'));
    end if;
  end if;

  return '{}'::jsonb;
end;
$$;
revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
grant usage on schema public to supabase_auth_admin;
