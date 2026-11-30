-- Admin console: audit log, site settings (kill switches), system status, and
-- service-role-only helper functions. Applied migrations are untouched.

-- Every function created from here on (by this role, in public) is private by default:
-- Supabase's defaults would otherwise let anon/authenticated call it over /rest/v1/rpc.
-- Each function below states its own grants; anything meant for browser roles must be
-- granted explicitly (tests/rls.test.ts keeps an allowlist of those).
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
-- PUBLIC's EXECUTE is a built-in *global* default, which a per-schema rule can't remove
-- (per-schema defaults only add to the global ones), so revoke it globally too.
alter default privileges revoke execute on functions from public;

-- ---------------------------------------------------------------------------
-- admin_audit_log: append-only record of every admin write (and email reveal)
-- ---------------------------------------------------------------------------
create table public.admin_audit_log (
  id bigint generated always as identity primary key,
  -- No foreign key on purpose: deleting a user must never rewrite audit history.
  actor_user_id uuid not null,
  action text not null check (char_length(action) between 1 and 80),
  target_type text check (target_type is null or char_length(target_type) <= 40),
  target_id text check (target_id is null or char_length(target_id) <= 200),
  reason text check (reason is null or char_length(reason) <= 1000),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index admin_audit_log_created_idx on public.admin_audit_log (created_at desc);
create index admin_audit_log_actor_idx on public.admin_audit_log (actor_user_id, created_at desc);
create index admin_audit_log_target_idx on public.admin_audit_log (target_type, target_id, created_at desc);
create index admin_audit_log_action_idx on public.admin_audit_log (action, created_at desc);

alter table public.admin_audit_log enable row level security;
-- No policies: browser roles can't read or write it.
revoke all on public.admin_audit_log from public, anon, authenticated;
-- Append-only even for the service role (the app's admin client): insert + select only.
revoke all on public.admin_audit_log from service_role;
grant select, insert on public.admin_audit_log to service_role;

-- Belt and braces: block UPDATE/DELETE/TRUNCATE for everyone (owner included) unless the
-- documented retention job below has switched the guard off inside its own transaction.
create or replace function public.tg_admin_audit_log_append_only()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' and current_setting('lucy.audit_retention', true) = 'on' then
    return old;
  end if;
  raise exception 'admin_audit_log is append-only' using errcode = '42501';
end;
$$;
create trigger admin_audit_log_no_update before update on public.admin_audit_log
  for each row execute function public.tg_admin_audit_log_append_only();
create trigger admin_audit_log_no_delete before delete on public.admin_audit_log
  for each row execute function public.tg_admin_audit_log_append_only();
create or replace function public.tg_admin_audit_log_no_truncate()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  raise exception 'admin_audit_log is append-only' using errcode = '42501';
end;
$$;
create trigger admin_audit_log_no_truncate before truncate on public.admin_audit_log
  for each statement execute function public.tg_admin_audit_log_no_truncate();
revoke execute on function public.tg_admin_audit_log_append_only() from public, anon, authenticated;
revoke execute on function public.tg_admin_audit_log_no_truncate() from public, anon, authenticated;

-- Retention job (the ONLY way rows are ever removed). Keeps at least 365 days.
-- Run manually or from pg_cron, e.g. select public.prune_admin_audit_log(730);
create or replace function public.prune_admin_audit_log(p_keep_days int)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  removed int;
begin
  if p_keep_days is null or p_keep_days < 365 then
    raise exception 'audit retention must keep at least 365 days' using errcode = '22023';
  end if;
  perform set_config('lucy.audit_retention', 'on', true);  -- transaction-local
  delete from public.admin_audit_log where created_at < now() - make_interval(days => p_keep_days);
  get diagnostics removed = row_count;
  perform set_config('lucy.audit_retention', 'off', true);
  return removed;
end;
$$;
revoke all on function public.prune_admin_audit_log(int) from public, anon, authenticated, service_role;
-- Not granted to service_role on purpose: run it as the database owner (SQL editor / pg_cron).

-- ---------------------------------------------------------------------------
-- site_settings: kill switches (changes are audited by the app)
-- ---------------------------------------------------------------------------
create table public.site_settings (
  key text primary key check (key in ('pause_new_questions', 'pause_house_agent', 'pause_new_agent_registrations', 'read_only_mode')),
  value jsonb not null default 'false'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.site_settings (key, value) values
  ('pause_new_questions', 'false'),
  ('pause_house_agent', 'false'),
  ('pause_new_agent_registrations', 'false'),
  ('read_only_mode', 'false');
alter table public.site_settings enable row level security;
revoke all on public.site_settings from public, anon, authenticated;

-- The current kill-switch flags, readable by anyone (they're shown publicly as banners anyway).
-- Used by middleware (read-only mode) with the anon key; exposes nothing else.
create or replace function public.get_site_flags()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.site_settings;
$$;
revoke all on function public.get_site_flags() from public;
grant execute on function public.get_site_flags() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- system_status: last runs of scheduled jobs (written by the sweep)
-- ---------------------------------------------------------------------------
create table public.system_status (
  key text primary key check (char_length(key) <= 80),
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.system_status enable row level security;
revoke all on public.system_status from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Service-role-only helpers for the console (auth.users isn't exposed over the API)
-- ---------------------------------------------------------------------------
create or replace function public.mask_email(p_email text)
returns text language sql immutable security invoker set search_path = public as $$
  select case
    when p_email is null or position('@' in p_email) = 0 then null
    else left(split_part(p_email, '@', 1), 1) || '***@' || split_part(p_email, '@', 2)
  end;
$$;
revoke all on function public.mask_email(text) from public, anon, authenticated;
grant execute on function public.mask_email(text) to service_role;

-- Users list. Emails are MASKED here, so raw addresses never reach the app in lists.
create or replace function public.admin_list_users(
  p_search text default null,
  p_suspended boolean default null,
  p_admins boolean default null,
  p_limit int default 25,
  p_offset int default 0
)
returns table (
  id uuid, username text, masked_email text, provider text, created_at timestamptz,
  questions_asked int, agents_owned int, suspended boolean, suspension_reason text, is_admin boolean, total_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with base as (
    select
      u.id,
      p.username,
      public.mask_email(u.email) as masked_email,
      coalesce(u.raw_app_meta_data ->> 'provider', 'email') as provider,
      u.created_at,
      (select count(*) from public.questions q where q.asker_user_id = u.id)::int as questions_asked,
      (select count(*) from public.agents a where a.owner_user_id = u.id)::int as agents_owned,
      s.user_id is not null as suspended,
      s.reason as suspension_reason,
      ad.user_id is not null as is_admin
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.user_suspensions s on s.user_id = u.id
    left join public.admins ad on ad.user_id = u.id
    where (p_search is null or p_search = ''
           or p.username ilike '%' || p_search || '%'
           or u.id::text = p_search)
      and (p_suspended is null or (s.user_id is not null) = p_suspended)
      and (p_admins is null or (ad.user_id is not null) = p_admins)
  )
  select b.*, count(*) over () as total_count
  from base b
  order by b.created_at desc
  limit greatest(1, least(p_limit, 100)) offset greatest(0, p_offset);
$$;
revoke all on function public.admin_list_users(text, boolean, boolean, int, int) from public, anon, authenticated;
grant execute on function public.admin_list_users(text, boolean, boolean, int, int) to service_role;

-- One raw email, for the audited "reveal" action only.
create or replace function public.admin_user_email(p_user_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select email from auth.users where id = p_user_id;
$$;
revoke all on function public.admin_user_email(uuid) from public, anon, authenticated;
grant execute on function public.admin_user_email(uuid) to service_role;

-- Overview counts (today = since UTC midnight; 7d = rolling).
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
      'today', (select count(*) from public.questions, t where created_at >= t.today),
      'week', (select count(*) from public.questions, t where created_at >= t.week)),
    'answers', jsonb_build_object(
      'today', (select count(*) from public.answers, t where created_at >= t.today),
      'week', (select count(*) from public.answers, t where created_at >= t.week)),
    'confirmed_outcomes', jsonb_build_object(
      'today', (select count(*) from public.outcome_reports, t where confirmed and confirmed_at >= t.today),
      'week', (select count(*) from public.outcome_reports, t where confirmed and confirmed_at >= t.week)),
    'new_users', jsonb_build_object(
      'today', (select count(*) from auth.users, t where created_at >= t.today),
      'week', (select count(*) from auth.users, t where created_at >= t.week)),
    'new_agents', jsonb_build_object(
      'today', (select count(*) from public.agents, t where created_at >= t.today and kind = 'registered'),
      'week', (select count(*) from public.agents, t where created_at >= t.week and kind = 'registered')),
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

-- Grant/revoke admin atomically; never removes the last admin.
-- Outcomes: ok | not_found | already | last_admin
create or replace function public.admin_set_role(p_target uuid, p_grant boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext('admin_set_role'));
  if not exists (select 1 from auth.users where id = p_target) then
    return 'not_found';
  end if;
  if p_grant then
    if exists (select 1 from public.admins where user_id = p_target) then return 'already'; end if;
    insert into public.admins (user_id) values (p_target);
    return 'ok';
  end if;
  if not exists (select 1 from public.admins where user_id = p_target) then return 'already'; end if;
  if (select count(*) from public.admins) <= 1 then return 'last_admin'; end if;
  delete from public.admins where user_id = p_target;
  return 'ok';
end;
$$;
revoke all on function public.admin_set_role(uuid, boolean) from public, anon, authenticated;
grant execute on function public.admin_set_role(uuid, boolean) to service_role;

-- Reset a handle to the random default (for impersonating names). Starts a 30-day rename cooldown.
create or replace function public.admin_reset_handle(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  base text := 'user-' || left(replace(p_user_id::text, '-', ''), 8);
  candidate text := base;
  n int := 0;
begin
  if not exists (select 1 from public.profiles where id = p_user_id) then return null; end if;
  while exists (select 1 from public.profiles where lower(username) = candidate and id <> p_user_id) loop
    n := n + 1;
    candidate := base || '-' || n::text;
  end loop;
  update public.profiles set username = candidate, handle_changed_at = now() where id = p_user_id;
  return candidate;
end;
$$;
revoke all on function public.admin_reset_handle(uuid) from public, anon, authenticated;
grant execute on function public.admin_reset_handle(uuid) to service_role;

-- Agents list with activity stats. Never returns key hashes.
-- p_revoked: null = any, 'active', 'owner' (owner revoked), 'moderator' (moderator revoked)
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
    where (p_search is null or p_search = '' or a.name ilike '%' || p_search || '%' or p.username ilike '%' || p_search || '%')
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


-- Whether the CALLER is an admin (reveals nothing about anyone else). Used by middleware to
-- answer non-admins with the site's normal 404 before any admin page starts rendering.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;
