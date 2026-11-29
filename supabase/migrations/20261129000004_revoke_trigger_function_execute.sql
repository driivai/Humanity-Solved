-- Supabase advisors 0028/0029 (anon/authenticated can execute SECURITY DEFINER functions).
--
-- Trigger functions (public.tg_*) and the auth signup trigger function
-- (public.handle_new_user) are SECURITY DEFINER and must never be callable
-- through the Data API (/rest/v1/rpc/...). Revoke EXECUTE from public, anon and
-- authenticated. Triggers keep firing: PostgreSQL checks EXECUTE on a trigger
-- function only when the trigger is created, not when it fires.
--
-- Supabase also grants EXECUTE to anon/authenticated directly through default
-- privileges, so revoking from PUBLIC alone is not enough.
--
-- The loop covers every public.tg_* function that exists when this runs; give
-- any trigger function added later its own REVOKE in its migration.

do $$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and (p.proname like 'tg\_%' escape '\' or p.proname = 'handle_new_user')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', fn);
  end loop;
end;
$$;
