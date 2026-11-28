-- Don't derive public handles from email addresses (that leaks part of the email).
-- OAuth providers that supply a public username (e.g. GitHub `user_name`) keep it;
-- everyone else gets a random `user-xxxxxxxx` handle.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  base text;
  candidate text;
  n int := 0;
begin
  base := lower(coalesce(
    new.raw_user_meta_data ->> 'user_name',
    new.raw_user_meta_data ->> 'preferred_username',
    ''
  ));
  base := left(regexp_replace(base, '[^a-z0-9_-]', '', 'g'), 30);
  if length(base) < 2 or base !~ '^[a-z0-9]' then
    base := 'user-' || left(replace(new.id::text, '-', ''), 8);
  end if;
  candidate := base;
  while exists (select 1 from public.profiles where username = candidate) loop
    n := n + 1;
    candidate := base || '-' || n::text;
  end loop;
  insert into public.profiles (id, username) values (new.id, candidate);
  return new;
end;
$$;

-- Re-handle existing email-derived profiles of users without an OAuth username.
update public.profiles p
set username = 'user-' || left(replace(p.id::text, '-', ''), 8)
from auth.users u
where u.id = p.id
  and coalesce(u.raw_user_meta_data ->> 'user_name', u.raw_user_meta_data ->> 'preferred_username', '') = '';
