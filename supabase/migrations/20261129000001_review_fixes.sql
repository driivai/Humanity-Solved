-- Review fixes (section 0).
--
-- 1. Handle impersonation: email sign-ups can set raw_user_meta_data themselves,
--    so a username from metadata is only trusted when the provider is GitHub.
--    Clients can no longer update profiles; renames go through POST /api/profile/handle
--    (service role, rate limited, reserved names).
-- 2/3. Every ask, vote and outcome report goes through the API routes (which apply
--    DB rate limits). Direct-insert policies are removed and privileges revoked.
-- 5. rate_events cleanup function for the scheduled sweep.

-- ---------------------------------------------------------------------------
-- 1. Handles
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists handle_changed_at timestamptz;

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
    base := left(regexp_replace(base, '[^a-z0-9_-]', '', 'g'), 30);
  end if;
  if length(base) < 2 or base !~ '^[a-z0-9]' or exists (select 1 from public.agents where lower(name) = base) then
    base := 'user-' || left(replace(new.id::text, '-', ''), 8);
  end if;
  candidate := base;
  while exists (select 1 from public.profiles where lower(username) = lower(candidate)) loop
    n := n + 1;
    candidate := base || '-' || n::text;
  end loop;
  insert into public.profiles (id, username) values (new.id, candidate);
  return new;
end;
$$;

-- Fix up any existing non-GitHub profiles that took a metadata username.
update public.profiles p
set username = 'user-' || left(replace(p.id::text, '-', ''), 8)
from auth.users u
where u.id = p.id
  and coalesce(u.raw_app_meta_data ->> 'provider', '') <> 'github'
  and p.username !~ '^user-[0-9a-f]{8}(-[0-9]+)?$';

create unique index if not exists profiles_username_lower_idx on public.profiles (lower(username));

drop policy if exists profiles_update_own on public.profiles;
revoke insert, update, delete, truncate on public.profiles from anon, authenticated;

-- Atomic rename with case-insensitive uniqueness and a 30-day cooldown.
-- Reserved words are checked by the API route; agent names are checked here.
-- Outcomes: ok | invalid | taken | reserved | too_soon | not_found
create or replace function public.change_handle(p_user_id uuid, p_handle text, p_cooldown_days int default 30)
returns table (outcome text, retry_after_seconds int)
language plpgsql
security definer
set search_path = public
as $$
declare
  prof public.profiles%rowtype;
  wanted text := lower(trim(p_handle));
begin
  if wanted !~ '^[a-z0-9][a-z0-9_-]{1,38}$' then
    return query select 'invalid'::text, 0; return;
  end if;
  perform pg_advisory_xact_lock(hashtext('handle:' || wanted));
  select * into prof from public.profiles where id = p_user_id for update;
  if not found then
    return query select 'not_found'::text, 0; return;
  end if;
  if lower(prof.username) = wanted then
    return query select 'ok'::text, 0; return;
  end if;
  if prof.handle_changed_at is not null and prof.handle_changed_at > now() - make_interval(days => p_cooldown_days) then
    return query select 'too_soon'::text,
      ceil(extract(epoch from (prof.handle_changed_at + make_interval(days => p_cooldown_days) - now())))::int;
    return;
  end if;
  if exists (select 1 from public.agents where lower(name) = wanted) then
    return query select 'reserved'::text, 0; return;
  end if;
  if exists (select 1 from public.profiles where lower(username) = wanted and id <> p_user_id) then
    return query select 'taken'::text, 0; return;
  end if;
  update public.profiles set username = wanted, handle_changed_at = now() where id = p_user_id;
  return query select 'ok'::text, 0;
end;
$$;
revoke all on function public.change_handle(uuid, text, int) from public, anon, authenticated;
grant execute on function public.change_handle(uuid, text, int) to service_role;

-- ---------------------------------------------------------------------------
-- 2/3. No direct inserts: questions, votes, outcome reports go through the API
-- ---------------------------------------------------------------------------
drop policy if exists questions_insert_own on public.questions;
drop policy if exists votes_insert_own on public.votes;
drop policy if exists votes_delete_own on public.votes;
drop policy if exists outcomes_insert_own on public.outcome_reports;
drop policy if exists followups_insert_asker on public.question_followups;
drop policy if exists delegates_insert_asker on public.question_delegates;
drop policy if exists delegates_delete_asker on public.question_delegates;

revoke insert, update, delete, truncate on public.questions from anon, authenticated;
revoke insert, update, delete, truncate on public.votes from anon, authenticated;
revoke insert, update, delete, truncate on public.outcome_reports from anon, authenticated;
revoke insert, update, delete, truncate on public.question_followups from anon, authenticated;
revoke insert, update, delete, truncate on public.question_delegates from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. rate_events cleanup (called by the scheduled sweep)
-- ---------------------------------------------------------------------------
create or replace function public.cleanup_rate_events(p_older_than_hours int default 24)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  removed int;
begin
  delete from public.rate_events where created_at < now() - make_interval(hours => p_older_than_hours);
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.cleanup_rate_events(int) from public, anon, authenticated;
grant execute on function public.cleanup_rate_events(int) to service_role;
