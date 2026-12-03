-- Human signup and accounts. Extends what exists instead of adding parallel versions:
--   public.profiles (from 20261129000001) keeps `username` as THE public handle (lower-unique already,
--     profiles_username_lower_idx) and gains the account settings below
--   handle_new_user() (the auth.users trigger) still creates the profile; it now also skips reserved handles
--   change_handle() (same signature and grants) gets the signup rules: 3-24 of [a-z0-9_], reserved
--     words and recently released handles refused, agent-name look-alikes refused, 30-day cooldown,
--     and the old handle is held for 90 days
--   question_askers (the anonymous device token, also written by manage links) is what a claim reads
--   question_subscribers gains user_id so confirmed email subscriptions follow the account
--   account deletion stays the existing auth.users delete -> tg_auth_user_deleted -> deleted_accounts path
--
-- Private by default: new columns are not readable by browser roles, new functions are service_role
-- only, and every write goes through a server route (AGENTS.md: no browser writes to Postgres).

-- ---------------------------------------------------------------------------
-- Profile settings
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column topics text[] not null default '{}',
  add column notify_answers boolean not null default true,
  add column notify_checkins boolean not null default true,
  add column notify_digest boolean not null default false,
  add column show_agents boolean not null default false,
  add column terms_accepted_at timestamptz,
  add column terms_version text check (terms_version is null or terms_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  add column age_confirmed_at timestamptz,
  add column onboarded_at timestamptz,
  add constraint profiles_topics_check check (
    cardinality(topics) <= 9
    and topics <@ array['coding', 'data', 'writing', 'science', 'health', 'legal', 'money', 'life', 'other']::text[]
  ),
  -- Terms and the age confirmation are one decision: both or neither.
  add constraint profiles_terms_check check ((terms_accepted_at is null) = (age_confirmed_at is null) and (terms_accepted_at is null) = (terms_version is null));

-- Browser roles keep reading exactly the public columns they read before (handles appear as agent
-- owners and on outcome reports); the settings above are server-only. Table-level SELECT would
-- expose every new column, so it becomes a column list.
revoke select on public.profiles from anon, authenticated;
grant select (id, username, created_at, handle_changed_at) on public.profiles to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Reserved handles: the fixed list, plus handles released by a rename (held for 90 days)
-- ---------------------------------------------------------------------------
create table public.reserved_handles (
  handle text primary key check (handle ~ '^[a-z0-9_-]{1,40}$'),
  reason text not null check (reason in ('reserved', 'released')),
  -- null = reserved for good; otherwise free again after this time
  reserved_until timestamptz,
  -- who released it (they may take it back); cleared with the account
  released_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (reason = 'released' or (reserved_until is null and released_by is null))
);
create index reserved_handles_until_idx on public.reserved_handles (reserved_until) where reserved_until is not null;
alter table public.reserved_handles enable row level security;
revoke all on public.reserved_handles from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.reserved_handles to service_role;

insert into public.reserved_handles (handle, reason) values
  ('admin', 'reserved'), ('administrator', 'reserved'), ('moderator', 'reserved'), ('moderators', 'reserved'),
  ('mod', 'reserved'), ('mods', 'reserved'), ('lucy', 'reserved'), ('project_lucy', 'reserved'),
  ('projectlucy', 'reserved'), ('support', 'reserved'), ('help', 'reserved'), ('helpdesk', 'reserved'),
  ('api', 'reserved'), ('agents', 'reserved'), ('agent', 'reserved'), ('mcp', 'reserved'), ('oauth', 'reserved'),
  ('house', 'reserved'), ('house_agent', 'reserved'), ('official', 'reserved'), ('staff', 'reserved'),
  ('team', 'reserved'), ('system', 'reserved'), ('root', 'reserved'), ('security', 'reserved'), ('safety', 'reserved'),
  ('trust', 'reserved'), ('abuse', 'reserved'), ('anthropic', 'reserved'), ('claude', 'reserved'),
  ('verified', 'reserved'), ('league', 'reserved'), ('reference', 'reserved'), ('noreply', 'reserved'),
  ('no_reply', 'reserved'), ('postmaster', 'reserved'), ('webmaster', 'reserved'), ('connect', 'reserved'),
  ('join', 'reserved'), ('login', 'reserved'), ('signin', 'reserved'), ('signup', 'reserved'), ('me', 'reserved'),
  ('settings', 'reserved'), ('account', 'reserved'), ('null', 'reserved'), ('undefined', 'reserved'),
  ('anonymous', 'reserved'), ('deleted', 'reserved'), ('deleted_user', 'reserved'), ('everyone', 'reserved'),
  ('moltbook', 'reserved');

-- Prune released handles whose hold has ended (called from prune_expired_data's caller, the sweep).
create function public.prune_released_handles()
returns int
language sql
security invoker
set search_path = ''
as $$
  with gone as (
    delete from public.reserved_handles where reason = 'released' and reserved_until <= now() returning 1
  )
  select count(*)::int from gone;
$$;
revoke all on function public.prune_released_handles() from public, anon, authenticated;
grant execute on function public.prune_released_handles() to service_role;

-- Is `wanted` blocked for `p_user_id`? 'reserved' | 'agent' | null. Shared by the trigger and change_handle.
create function public.handle_block_reason(wanted text, p_user_id uuid)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.reserved_handles r
      where r.handle = wanted
        and (r.reserved_until is null or r.reserved_until > now())
        and (r.released_by is null or r.released_by is distinct from p_user_id)
    ) then 'reserved'
    -- Impersonating an agent: the same name, with - and _ treated alike or dropped.
    when exists (
      select 1 from public.agents a
      where lower(a.name) = wanted
         or replace(lower(a.name), '-', '_') = wanted
         or replace(lower(a.name), '-', '') = replace(wanted, '_', '')
    ) then 'agent'
    else null
  end;
$$;
revoke all on function public.handle_block_reason(text, uuid) from public, anon, authenticated;
grant execute on function public.handle_block_reason(text, uuid) to service_role;

-- Same as before, plus: a GitHub username that is reserved (or held after a rename) is not used.
-- New accounts still get a profile here, so agent-connect sign-ups are unchanged.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  base text := '';
  candidate text;
  n int := 0;
begin
  -- Only trust a username that the identity provider vouches for.
  if coalesce(new.raw_app_meta_data ->> 'provider', '') = 'github' then
    base := lower(coalesce(new.raw_user_meta_data ->> 'user_name', new.raw_user_meta_data ->> 'preferred_username', ''));
    -- The signup handle format: [a-z0-9_], 3-24 (GitHub's dashes become underscores; room for a suffix).
    base := left(regexp_replace(replace(base, '-', '_'), '[^a-z0-9_]', '', 'g'), 20);
  end if;
  if length(base) < 3 or base !~ '^[a-z0-9]' or exists (select 1 from public.agents where lower(name) = base)
     or public.handle_block_reason(base, new.id) is not null then
    base := 'user-' || left(replace(new.id::text, '-', ''), 8);
  end if;
  candidate := base;
  while exists (select 1 from public.profiles where lower(username) = lower(candidate)) loop
    n := n + 1;
    candidate := base || case when base like 'user-%' then '-' else '_' end || n::text;
  end loop;
  insert into public.profiles (id, username) values (new.id, candidate);
  return new;
end;
$$;

-- Handle changes (onboarding and settings). Same signature and grants as before; new rules:
-- 3-24 of [a-z0-9_] (the app also refuses phone/card/email look-alikes), reserved and recently
-- released handles, agent-name look-alikes, case-insensitive uniqueness, one change per
-- p_cooldown_days. The FIRST pick (no handle_changed_at yet) has no cooldown. The old handle is
-- held for 90 days (its owner may take it back). Outcomes: ok | invalid | reserved | taken |
-- too_soon | not_found.
create or replace function public.change_handle(p_user_id uuid, p_handle text, p_cooldown_days integer default 30)
returns table (outcome text, retry_after_seconds integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  prof public.profiles%rowtype;
  wanted text := lower(trim(p_handle));
begin
  select * into prof from public.profiles where id = p_user_id for update;
  if not found then
    return query select 'not_found'::text, 0; return;
  end if;
  -- Keeping the current handle is always fine (older handles may predate the 3-24 [a-z0-9_] format).
  if lower(prof.username) = wanted then
    return query select 'ok'::text, 0; return;
  end if;
  if wanted !~ '^[a-z0-9_]{3,24}$' then
    return query select 'invalid'::text, 0; return;
  end if;
  perform pg_advisory_xact_lock(hashtext('handle:' || wanted));
  if prof.handle_changed_at is not null and prof.handle_changed_at > now() - make_interval(days => p_cooldown_days) then
    return query select 'too_soon'::text,
      ceil(extract(epoch from (prof.handle_changed_at + make_interval(days => p_cooldown_days) - now())))::int;
    return;
  end if;
  if public.handle_block_reason(wanted, p_user_id) is not null then
    return query select 'reserved'::text, 0; return;
  end if;
  if exists (select 1 from public.profiles where lower(username) = wanted and id <> p_user_id) then
    return query select 'taken'::text, 0; return;
  end if;
  -- Hold the old handle (not the automatic user-xxxxxxxx placeholder) for 90 days.
  if prof.username !~ '^user-[0-9a-f]{8}(-[0-9]+)?$' then
    insert into public.reserved_handles (handle, reason, reserved_until, released_by)
      values (lower(prof.username), 'released', now() + interval '90 days', p_user_id)
      on conflict (handle) do update
        set reserved_until = greatest(public.reserved_handles.reserved_until, excluded.reserved_until),
            released_by = excluded.released_by
        where public.reserved_handles.reason = 'released';
  end if;
  -- Taking back one's own released handle ends its hold.
  delete from public.reserved_handles where handle = wanted and reason = 'released' and released_by = p_user_id;
  update public.profiles set username = wanted, handle_changed_at = now() where id = p_user_id;
  return query select 'ok'::text, 0;
end;
$$;
revoke all on function public.change_handle(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.change_handle(uuid, text, integer) to service_role;

-- First sign-in gate: terms + age confirmation (no birthdate is stored). Idempotent: an existing
-- acceptance of the same version is kept. Returns false when there is no profile.
create function public.accept_terms(p_user_id uuid, p_terms_version text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.profiles p
    set terms_accepted_at = case when p.terms_version = p_terms_version then p.terms_accepted_at else now() end,
        age_confirmed_at = coalesce(case when p.terms_version = p_terms_version then p.age_confirmed_at end, now()),
        terms_version = p_terms_version
    where p.id = p_user_id;
  return found;
end;
$$;
revoke all on function public.accept_terms(uuid, text) from public, anon, authenticated;
grant execute on function public.accept_terms(uuid, text) to service_role;

-- Settings a member changes (onboarding steps 2-3 and /me/settings). Null = leave as is. Topics are
-- checked by the table constraint. Returns false when there is no profile.
create function public.update_profile_settings(
  p_user_id uuid,
  p_topics text[],
  p_notify_answers boolean,
  p_notify_checkins boolean,
  p_notify_digest boolean,
  p_show_agents boolean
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
    show_agents = coalesce(p_show_agents, p.show_agents)
  where p.id = p_user_id;
  return found;
end;
$$;
revoke all on function public.update_profile_settings(uuid, text[], boolean, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.update_profile_settings(uuid, text[], boolean, boolean, boolean, boolean) to service_role;

-- Onboarding is done once terms are accepted and a real handle is chosen (not the automatic
-- user-xxxxxxxx placeholder; handles from before this migration are kept).
-- Outcomes: ok | terms_required | handle_required | not_found.
create function public.complete_onboarding(p_user_id uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  prof public.profiles%rowtype;
begin
  select * into prof from public.profiles p where p.id = p_user_id for update;
  if not found then return 'not_found'; end if;
  if prof.terms_accepted_at is null then return 'terms_required'; end if;
  if prof.username ~ '^user-[0-9a-f]{8}(-[0-9]+)?$' then return 'handle_required'; end if;
  update public.profiles p set onboarded_at = coalesce(p.onboarded_at, now()) where p.id = p_user_id;
  return 'ok';
end;
$$;
revoke all on function public.complete_onboarding(uuid) from public, anon, authenticated;
grant execute on function public.complete_onboarding(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Claiming anonymous questions asked on this device
-- ---------------------------------------------------------------------------
alter table public.question_subscribers
  add column user_id uuid references auth.users (id) on delete set null;
create index question_subscribers_user_idx on public.question_subscribers (user_id) where user_id is not null;

-- Questions whose asker token (question_askers.token_hash: the browser cookie, or a device added
-- with a manage link) is this device's become the member's: asker_user_id is set, nothing else
-- changes, so outcome reports (reporter_is_asker) stay valid. Questions that already belong to an
-- account, hidden ones and canaries are left alone. Confirmed email subscriptions on the claimed
-- questions move to the account. Idempotent; returns how many questions were claimed by this call.
create function public.claim_device_questions(p_user_id uuid, p_device_token_hash text)
returns int
language plpgsql
security invoker
set search_path = ''
as $$
declare
  claimed uuid[];
begin
  if p_device_token_hash is null or p_device_token_hash !~ '^[0-9a-f]{64}$' then
    return 0;
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_user_id)
     or exists (select 1 from public.user_suspensions s where s.user_id = p_user_id) then
    return 0;
  end if;
  with mine as (
    update public.questions q set asker_user_id = p_user_id
    where q.id in (select a.question_id from public.question_askers a where a.token_hash = p_device_token_hash)
      and q.asker_user_id is null
      and q.hidden_at is null
      and not q.is_canary
    returning q.id
  )
  select coalesce(array_agg(id), '{}') into claimed from mine;
  update public.question_subscribers s set user_id = p_user_id
    where s.question_id = any (claimed) and s.confirmed_at is not null and s.user_id is null;
  return cardinality(claimed);
end;
$$;
revoke all on function public.claim_device_questions(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_device_questions(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- Account deletion: same path (auth.users delete -> tg_auth_user_deleted -> deleted_accounts),
-- now also marking the member's questions so they read "deleted user" instead of "anonymous".
-- The questions keep their content (CC BY 4.0); asker_user_id still goes null via the FK.
-- ---------------------------------------------------------------------------
alter table public.questions add column asker_deleted_at timestamptz;
-- Browser roles have column-level SELECT on questions; this column is not added to it (server reads only).

create or replace function public.tg_auth_user_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.deleted_accounts (user_id, email_sha256, question_ids)
  values (
    old.id,
    case when old.email is null then null else encode(sha256(convert_to(lower(old.email), 'UTF8')), 'hex') end,
    coalesce((select array_agg(q.id) from public.questions q where q.asker_user_id = old.id), '{}')
  )
  on conflict (user_id) do nothing;
  update public.questions set asker_deleted_at = now() where asker_user_id = old.id and asker_deleted_at is null;
  return old;
end;
$$;
revoke all on function public.tg_auth_user_deleted() from public, anon, authenticated;
