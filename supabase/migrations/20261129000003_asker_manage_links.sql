-- Anonymous askers across devices (section 4).
-- A question can have several asker browser tokens (one per device), and the asker
-- can get single-use "manage your question" links that add a new device.

create table public.question_askers (
  question_id uuid not null references public.questions (id) on delete cascade,
  token_hash text not null,
  created_at timestamptz not null default now(),
  primary key (question_id, token_hash)
);
create index question_askers_token_idx on public.question_askers (token_hash);

insert into public.question_askers (question_id, token_hash)
  select question_id, asker_token_hash from public.question_private where asker_token_hash is not null
  on conflict do nothing;

create table public.asker_manage_tokens (
  token_hash text primary key,                -- HMAC of the token; the token itself is never stored
  question_id uuid not null references public.questions (id) on delete cascade,
  purpose text not null check (purpose in ('page', 'email')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  used_at timestamptz
);
create index asker_manage_tokens_q_idx on public.asker_manage_tokens (question_id);

alter table public.question_askers enable row level security;
alter table public.asker_manage_tokens enable row level security;
revoke all on public.question_askers from anon, authenticated;
revoke all on public.asker_manage_tokens from anon, authenticated;

-- Atomically consume a manage token and register the new device's asker token.
-- Outcomes: ok | invalid | used | expired
create or replace function public.redeem_manage_token(p_question_id uuid, p_token_hash text, p_device_token_hash text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.asker_manage_tokens%rowtype;
begin
  select * into t from public.asker_manage_tokens where token_hash = p_token_hash and question_id = p_question_id for update;
  if not found then return 'invalid'; end if;
  if t.used_at is not null then return 'used'; end if;
  if t.expires_at < now() then return 'expired'; end if;
  update public.asker_manage_tokens set used_at = now() where token_hash = p_token_hash;
  insert into public.question_askers (question_id, token_hash) values (p_question_id, p_device_token_hash)
    on conflict do nothing;
  return 'ok';
end;
$$;
revoke all on function public.redeem_manage_token(uuid, text, text) from public, anon, authenticated;
grant execute on function public.redeem_manage_token(uuid, text, text) to service_role;
