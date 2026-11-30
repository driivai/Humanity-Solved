-- Console-managed additions to the application's bundled disposable domain list.
create table public.blocked_email_domains (
  domain text primary key check (
    char_length(domain) <= 253
    and domain ~ '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
  ),
  added_at timestamptz not null default now(),
  added_by uuid references auth.users (id) on delete set null
);

alter table public.blocked_email_domains enable row level security;
revoke all on public.blocked_email_domains from public, anon, authenticated, service_role;
grant select, insert, delete on public.blocked_email_domains to service_role;

-- The audited application action records the actor and reason before calling this RPC.
create function public.admin_revoke_user_agents(p_user_id uuid, p_reason text, p_actor_user_id uuid)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  affected integer;
begin
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 1000 then
    raise exception 'A revocation reason is required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.admins where user_id = p_actor_user_id) then
    raise exception 'An admin actor is required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return null;
  end if;

  -- Include owner-revoked agents so a later key rotation cannot reactivate them.
  -- Preserve the original actor for agents already revoked by a moderator.
  update public.agents
  set revoked_at = coalesce(revoked_at, now()), revoked_by_admin = true, revoked_by = p_actor_user_id
  where owner_user_id = p_user_id and kind = 'registered' and not revoked_by_admin;
  get diagnostics affected = row_count;
  return affected;
end;
$$;
revoke all on function public.admin_revoke_user_agents(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_revoke_user_agents(uuid, text, uuid) to service_role;
