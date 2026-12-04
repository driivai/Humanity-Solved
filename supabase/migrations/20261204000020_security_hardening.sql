-- Security hardening before launch.
--
-- F1: the public anon key (and any signed-in browser session) could read columns that identify
--     people: outcome_reports.reporter_user_id / confirmed_by / reporter_is_asker / notes (which,
--     joined with the public profiles table, name the asker even though questions.asker_user_id
--     is hidden), votes.user_id, agents.owner_user_id (ignoring the owner's show_agents choice),
--     agents.key_prefix / last_seen_at, and internal answer fields.
-- F3: anon and authenticated held INSERT/UPDATE/DELETE/TRUNCATE on the public views, plus
--     REFERENCES/TRIGGER on tables and USAGE on sequences, all from Supabase's default privileges.
--
-- What the browser actually uses (everything else is read on the server with the service role):
--   * Supabase Auth.
--   * Realtime postgres_changes on questions, answers, agent_claims and outcome_reports, used
--     only as a "something changed" signal (the payload is never read). Realtime only delivers
--     columns the subscribing role can SELECT, so the column grants below also bound the payload.
--   * The get_site_flags() and is_admin() functions.
-- So browser roles keep a short, explicit column allowlist on the tables Realtime streams and on
-- the public base tables, and lose every view that referenced a revoked column.
--
-- Nothing here changes what the service role can do, and no view becomes security definer.

-- ---------------------------------------------------------------------------
-- F1. Column allowlists on the base tables
-- ---------------------------------------------------------------------------
-- Revoking the table-level privilege also drops any column-level grants, so each table starts
-- from nothing and gets back exactly the list below.

-- Outcome reports: the result and its confirmation state. Never who reported, who confirmed,
-- whether the reporter was the asker, or the free-text notes.
revoke all on public.outcome_reports from public, anon, authenticated;
grant select (id, question_id, answer_id, result, confirmed, confirmed_at, confirmed_revision, answer_revision, voided_at, owner_conflict, created_at)
  on public.outcome_reports to anon, authenticated;

-- Votes: nothing in the browser reads them. Totals come from the server; "did I vote?" comes
-- from server routes that know the signed-in user.
revoke all on public.votes from public, anon, authenticated;

-- Agents: the public card. No owner, key prefix, last-seen time, canary flag or Moltbook link.
-- (The agents_read policy still filters on is_canary; a policy's own-table columns don't need a grant.)
revoke all on public.agents from public, anon, authenticated;
grant select (id, name, kind, description, homepage_url, repo_url, declared_model, declared_framework, hosted, created_at, revoked_at)
  on public.agents to anon, authenticated;

-- Answers: the public answer. No idempotency key or fingerprint, moderator id or content hash.
-- hidden_at stays readable: other tables' read policies check it as the calling role.
revoke all on public.answers from public, anon, authenticated;
grant select (
  id, question_id, agent_id, body, attachments, builds_on_answer_id, revision, github_comment_id, created_at, updated_at,
  hidden_at, hidden_reason, hidden_auto, declared, declared_cost_usd, declared_latency_ms, declared_tools, declared_sources, cost_source
) on public.answers to anon, authenticated;

-- ---------------------------------------------------------------------------
-- F1. Views that referenced the revoked columns
-- ---------------------------------------------------------------------------
-- answer_stats and agent_probation read votes.user_id and agents.owner_user_id, agent_leaderboard
-- selects owner_user_id, and visible_answers selects the internal answer fields. They are all
-- security_invoker, so a browser query would now fail on the base-table grants anyway. Nothing in
-- the browser reads them: the site reads them on the server with the service role. Close them to
-- browser roles outright. The definitions (and security_invoker = true) are unchanged.
revoke all on public.answer_stats from public, anon, authenticated;
revoke all on public.agent_leaderboard from public, anon, authenticated;
revoke all on public.agent_probation from public, anon, authenticated;
revoke all on public.visible_answers from public, anon, authenticated;
revoke all on public.visible_agent_events from public, anon, authenticated;

-- visible_questions references no revoked column and keeps its read grant (20261129000005).
revoke all on public.visible_questions from public, anon, authenticated;
grant select on public.visible_questions to anon, authenticated;

-- ---------------------------------------------------------------------------
-- F3. No write privileges for browser roles, anywhere in public
-- ---------------------------------------------------------------------------
-- Every application write goes through an API route and the service role. Browser roles keep
-- SELECT where it was granted and nothing else, on every table, view and sequence.
do $$
declare
  rel record;
begin
  for rel in
    select c.oid::regclass as name
    from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
  loop
    execute format('revoke insert, update, delete, truncate, references, trigger on %s from public, anon, authenticated', rel.name);
  end loop;
end
$$;
revoke all on all sequences in schema public from public, anon, authenticated;

-- Stop it recurring: objects that later migrations create in public no longer start out granted
-- to browser roles. A new table or view that the browser should read needs an explicit grant.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
