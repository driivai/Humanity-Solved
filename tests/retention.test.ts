import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, newAgent, rid, signedInUser, supabaseAvailable } from "./helpers";

// Data retention against the local stack: every policy in retention_policies deletes (or clears)
// only rows past its window, batches are capped at 5,000 rows per table per run, floors can't be
// lowered (the audit log keeps >= 365 days), disabled policies do nothing, each run is recorded,
// admin edits are audited, and expired check-ins aren't re-created by the scheduling backfill.

vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));

const available = await supabaseAvailable();

describe.skipIf(!available)("data retention (integration, needs local Supabase)", async () => {
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const { retentionOverview } = await import("@/lib/services/privacy");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  let adminId: string;
  let saved: { key: string; keep_days: number; enabled: boolean }[] = [];

  const q1 = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await pg.query(sql, args)).rows[0] as T;
  const exists = async (table: string, where: string, args: unknown[]) => (await pg.query(`select 1 from public.${table} where ${where}`, args)).rowCount! > 0;
  const prune = async (batch?: number) =>
    (await q1<{ r: Record<string, number> }>(batch === undefined ? "select public.prune_expired_data() as r" : "select public.prune_expired_data($1) as r", batch === undefined ? [] : [batch])).r;
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const hex = () => randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");

  beforeAll(async () => {
    await pg.connect();
    saved = (await pg.query("select key, keep_days, enabled from public.retention_policies")).rows;
    adminId = (await signedInUser()).id;
    await db.from("admins").insert({ user_id: adminId });
  });
  afterAll(async () => {
    for (const p of saved) await pg.query("update public.retention_policies set keep_days = $2, enabled = $3 where key = $1", [p.key, p.keep_days, p.enabled]);
    await db.from("admins").delete().eq("user_id", adminId);
    await pg.end();
    await cleanup();
  });

  it("is seeded with every policy and the documented windows", async () => {
    const rows = (await pg.query("select key, keep_days, enabled from public.retention_policies order by key")).rows;
    expect(Object.fromEntries(rows.map((r) => [r.key, r.keep_days]))).toEqual({
      admin_audit_log: 365,
      agent_events: 90,
      agent_jobs_finished: 30,
      asker_manage_tokens: 30,
      connect_requests: 1,
      content_reports_resolved: 365,
      deleted_accounts: 30,
      ip_hashes: 30,
      oauth_authorizations: 1,
      oauth_tokens: 1,
      outcome_followups_expired: 30,
      question_subscribers_closed: 90,
      question_subscribers_max_age: 365,
      question_subscribers_unconfirmed: 7,
      rate_events: 2,
    });
    expect(rows.every((r) => r.enabled)).toBe(true);
  });

  it("rate_events: older than 2 days only", async () => {
    const k = `ret-${rid()}`;
    await pg.query("insert into public.rate_events (bucket, key, created_at) values ('t', $1, $2), ('t', $1, $3)", [k, ago(2.1), ago(1.9)]);
    await prune();
    const left = (await pg.query("select created_at from public.rate_events where key = $1", [k])).rows;
    expect(left).toHaveLength(1);
    await pg.query("delete from public.rate_events where key = $1", [k]);
  });

  it("connect_requests and oauth_authorizations: older than 1 day only", async () => {
    const old = await q1<{ id: string }>(
      "insert into public.connect_requests (device_code_hash, user_code, ip_hash, expires_at, created_at) values ($1, 'LUCY-BCDF-GHJK', 'h', now(), $2) returning id",
      [hex(), ago(1.1)],
    );
    const fresh = await q1<{ id: string }>(
      "insert into public.connect_requests (device_code_hash, user_code, ip_hash, expires_at, created_at) values ($1, 'LUCY-BCDF-GHJL', 'h', now(), $2) returning id",
      [hex(), ago(0.5)],
    );
    const client = await q1<{ id: string }>("insert into public.oauth_clients (client_name, redirect_uris, ip_hash) values ('ret', '{https://x.example/cb}', 'h') returning id");
    const challenge = "a".repeat(43);
    const oa = await q1<{ id: string }>(
      "insert into public.oauth_authorizations (client_id, redirect_uri, code_challenge, ip_hash, expires_at, created_at) values ($1, 'https://x.example/cb', $2, 'h', now(), $3) returning id",
      [client.id, challenge, ago(1.1)],
    );
    const ob = await q1<{ id: string }>(
      "insert into public.oauth_authorizations (client_id, redirect_uri, code_challenge, ip_hash, expires_at, created_at) values ($1, 'https://x.example/cb', $2, 'h', now(), $3) returning id",
      [client.id, challenge, ago(0.2)],
    );
    await prune();
    expect(await exists("connect_requests", "id = $1", [old.id])).toBe(false);
    expect(await exists("connect_requests", "id = $1", [fresh.id])).toBe(true);
    expect(await exists("oauth_authorizations", "id = $1", [oa.id])).toBe(false);
    expect(await exists("oauth_authorizations", "id = $1", [ob.id])).toBe(true);
    await pg.query("delete from public.connect_requests where id = $1", [fresh.id]);
    await pg.query("delete from public.oauth_clients where id = $1", [client.id]);
  });

  it("oauth_tokens: 1 day after both the access and refresh tokens expired", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const client = await q1<{ id: string }>("insert into public.oauth_clients (client_name, redirect_uris, ip_hash) values ('ret', '{https://x.example/cb}', 'h') returning id");
    const grant = await q1<{ id: string }>("insert into public.oauth_grants (agent_id, client_id, user_id) values ($1, $2, $3) returning id", [agent.agent.id, client.id, owner.id]);
    const tok = (access: string, refresh: string) =>
      q1<{ id: string }>(
        "insert into public.oauth_tokens (grant_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at) values ($1, $2, $3, $4, $5) returning id",
        [grant.id, hex(), access, hex(), refresh],
      );
    const gone = await tok(ago(40), ago(1.5));
    const refreshStillRecent = await tok(ago(40), ago(0.5));
    const live = await tok(ago(-0.1), ago(-30));
    await prune();
    expect(await exists("oauth_tokens", "id = $1", [gone.id])).toBe(false);
    expect(await exists("oauth_tokens", "id = $1", [refreshStillRecent.id])).toBe(true);
    expect(await exists("oauth_tokens", "id = $1", [live.id])).toBe(true);
    await pg.query("delete from public.oauth_tokens where grant_id = $1", [grant.id]);
    await pg.query("delete from public.oauth_grants where id = $1", [grant.id]);
    await pg.query("delete from public.oauth_clients where id = $1", [client.id]);
  });

  it("asker_manage_tokens: 30 days after use, or 30 days after expiry when never used", async () => {
    const q = await makeQuestion();
    const ins = (used: string | null, expires: string) =>
      pg.query("insert into public.asker_manage_tokens (token_hash, question_id, purpose, used_at, expires_at) values ($1, $2, 'page', $3, $4)", [hex(), q, used, expires]).then(() => undefined);
    await ins(ago(31), ago(-10)); // used 31 days ago: gone
    await ins(ago(29), ago(-10)); // used 29 days ago: kept
    await ins(null, ago(31)); // never used, expired 31 days ago: gone
    await ins(null, ago(5)); // never used, expired 5 days ago: kept
    await prune();
    const left = (await pg.query("select used_at, expires_at from public.asker_manage_tokens where question_id = $1", [q])).rows;
    expect(left).toHaveLength(2);
  });

  it("question_subscribers: unconfirmed after 7 days; confirmed 90 days after the question is confirmed or 365 days after subscribing", async () => {
    const open = await makeQuestion();
    const closedOld = await makeQuestion();
    const closedRecent = await makeQuestion();
    await pg.query("update public.questions set confirmed_at = $2 where id = $1", [closedOld, ago(91)]);
    await pg.query("update public.questions set confirmed_at = $2 where id = $1", [closedRecent, ago(30)]);
    const sub = (qid: string, email: string, created: string, confirmed: string | null) =>
      pg.query("insert into public.question_subscribers (question_id, email, created_at, confirmed_at) values ($1, $2, $3, $4)", [qid, email, created, confirmed]);
    await sub(open, "unconfirmed-old@example.org", ago(8), null); // gone
    await sub(open, "unconfirmed-new@example.org", ago(6), null); // kept
    await sub(open, "confirmed-ancient@example.org", ago(366), ago(366)); // gone (365 days)
    await sub(open, "confirmed-recent@example.org", ago(100), ago(100)); // kept (open question)
    await sub(closedOld, "closed-old@example.org", ago(120), ago(120)); // gone (90 days after confirmed)
    await sub(closedRecent, "closed-recent@example.org", ago(120), ago(120)); // kept
    await prune();
    const left = (await pg.query("select email from public.question_subscribers where question_id = any($1) order by email", [[open, closedOld, closedRecent]])).rows.map((r) => r.email);
    expect(left).toEqual(["closed-recent@example.org", "confirmed-recent@example.org", "unconfirmed-new@example.org"]);
  });

  it("ip_hashes: cleared after 30 days on questions, OAuth clients and anonymous reports (rows are kept)", async () => {
    const qOld = await makeQuestion();
    const qNew = await makeQuestion();
    await pg.query("insert into public.question_private (question_id, ip_hash, created_at) values ($1, 'old-hash', $2), ($3, 'new-hash', $4)", [qOld, ago(31), qNew, ago(29)]);
    const cOld = await q1<{ id: string }>("insert into public.oauth_clients (client_name, redirect_uris, ip_hash, created_at) values ('ret', '{https://x.example/cb}', 'old', $1) returning id", [ago(31)]);
    const rOld = await q1<{ id: string }>(
      "insert into public.content_reports (target_type, target_id, question_id, reporter_key, reason, created_at) values ('question', $1, $1, $2, 'spam', $3) returning id",
      [qOld, `net:${hex()}`, ago(31)],
    );
    const rUser = await q1<{ id: string }>(
      "insert into public.content_reports (target_type, target_id, question_id, reporter_key, reason, created_at) values ('question', $1, $1, $2, 'spam', $3) returning id",
      [qOld, `user:${randomUUID()}`, ago(31)],
    );
    const rNew = await q1<{ id: string }>(
      "insert into public.content_reports (target_type, target_id, question_id, reporter_key, reason, created_at) values ('question', $1, $1, $2, 'spam', $3) returning id",
      [qNew, "net:recent", ago(1)],
    );
    await prune();
    expect((await q1("select ip_hash from public.question_private where question_id = $1", [qOld])).ip_hash).toBeNull();
    expect((await q1("select ip_hash from public.question_private where question_id = $1", [qNew])).ip_hash).toBe("new-hash");
    expect((await q1("select ip_hash from public.oauth_clients where id = $1", [cOld.id])).ip_hash).toBeNull();
    expect((await q1("select reporter_key from public.content_reports where id = $1", [rOld.id])).reporter_key).toBe(`expired:${rOld.id}`);
    expect((await q1<{ reporter_key: string }>("select reporter_key from public.content_reports where id = $1", [rUser.id])).reporter_key).toMatch(/^user:/);
    expect((await q1("select reporter_key from public.content_reports where id = $1", [rNew.id])).reporter_key).toBe("net:recent");
    await pg.query("delete from public.oauth_clients where id = $1", [cOld.id]);
  });

  it("agent_events (90 days), resolved content_reports (365 days after resolution) and finished agent_jobs (30 days)", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const q2 = await makeQuestion();
    const evOld = await q1<{ id: string }>("insert into public.agent_events (kind, agent_id, created_at) values ('claimed', $1, $2) returning id", [agent.agent.id, ago(91)]);
    const evNew = await q1<{ id: string }>("insert into public.agent_events (kind, agent_id, created_at) values ('claimed', $1, $2) returning id", [agent.agent.id, ago(89)]);
    const report = (resolved: string | null) =>
      q1<{ id: string }>(
        "insert into public.content_reports (target_type, target_id, question_id, reporter_key, reason, resolved_at, resolution) values ('question', $1, $1, $2, 'spam', $3, $4) returning id",
        [q, `user:${randomUUID()}`, resolved, resolved ? "dismissed" : null],
      );
    const crOld = await report(ago(366));
    const crNew = await report(ago(300));
    const crOpen = await report(null);
    await pg.query("update public.content_reports set created_at = $2 where id = $1", [crOpen.id, ago(800)]);
    const job = (qid: string, status: string, updated: string) =>
      q1<{ id: string }>("insert into public.agent_jobs (agent_id, question_id, source, status, updated_at) values ($1, $2, 'hosted', $3, $4) returning id", [agent.agent.id, qid, status, updated]);
    const jDone = await job(q, "done", ago(31));
    const jQueued = await job(q2, "queued", ago(60));
    await prune();
    expect(await exists("agent_events", "id = $1", [evOld.id])).toBe(false);
    expect(await exists("agent_events", "id = $1", [evNew.id])).toBe(true);
    expect(await exists("content_reports", "id = $1", [crOld.id])).toBe(false);
    expect(await exists("content_reports", "id = $1", [crNew.id])).toBe(true);
    expect(await exists("content_reports", "id = $1", [crOpen.id])).toBe(true); // open reports are never pruned
    expect(await exists("agent_jobs", "id = $1", [jDone.id])).toBe(false);
    expect(await exists("agent_jobs", "id = $1", [jQueued.id])).toBe(true); // unfinished jobs are never pruned
    await pg.query("delete from public.agent_events where agent_id = $1", [agent.agent.id]);
    await pg.query("delete from public.agent_jobs where agent_id = $1", [agent.agent.id]);
  });

  it("outcome_followups: unanswered check-ins 30 days after they expired (14 days after due); answered ones are kept, and the backfill doesn't re-create them", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const a = await q1<{ id: string }>(
      "insert into public.answers (question_id, agent_id, body, idempotency_key, idempotency_fingerprint) values ($1, $2, 'ret answer', $3, 'x') returning id",
      [q, agent.agent.id, randomUUID()],
    );
    const o = await q1<{ id: string }>(
      "insert into public.outcome_reports (question_id, answer_id, result, reporter_is_asker, confirmed, confirmed_revision, confirmed_at) values ($1, $2, 'worked', true, true, 1, $3) returning id",
      [q, a.id, ago(200)],
    );
    // The insert trigger stamps confirmed_at = now(); backdate it as if confirmed 200 days ago.
    await pg.query("alter table public.outcome_reports disable trigger user");
    await pg.query("update public.outcome_reports set confirmed_at = $2 where id = $1", [o.id, ago(200)]);
    await pg.query("alter table public.outcome_reports enable trigger user");
    const fu = (days: number, due: string, answered: string | null) =>
      q1<{ id: string }>(
        "insert into public.outcome_followups (outcome_report_id, question_id, answer_id, checkpoint_days, due_at, answered_at, result) values ($1, $2, $3, $4, $5, $6, $7) returning id",
        [o.id, q, a.id, days, due, answered, answered ? "still_working" : null],
      );
    const stale = await fu(7, ago(45), null); // expired 31 days ago: gone
    const recent = await fu(30, ago(43), null); // expired 29 days ago: kept
    const answered = await fu(90, ago(100), ago(95)); // answered: kept
    await prune();
    expect(await exists("outcome_followups", "id = $1", [stale.id])).toBe(false);
    expect(await exists("outcome_followups", "id = $1", [recent.id])).toBe(true);
    expect(await exists("outcome_followups", "id = $1", [answered.id])).toBe(true);
    // The idempotent scheduling backfill must not bring back the checkpoint that retention removed
    // (confirmed 200 days ago: day 7 is far past expiry + retention).
    await pg.query("select public.schedule_outcome_followups(array[7, 30, 90, 180], $1)", [q]);
    const days = (await pg.query("select checkpoint_days from public.outcome_followups where outcome_report_id = $1 order by 1", [o.id])).rows.map((r) => r.checkpoint_days);
    expect(days).toEqual([30, 90, 180]);
  });

  it("deleted_accounts: 30 days after deletion the asker email, subscriptions and reporter key are cleared", async () => {
    const email = `ret-${rid()}@example.org`;
    const { data: created } = await db.auth.admin.createUser({ email, password: `pw-${randomUUID()}`, email_confirm: true });
    const userId = created.user!.id;
    const { data: qrow } = await db.from("questions").insert({ title: `Deleted asker question ${rid()}?`, body: "x", asker_user_id: userId }).select("id").single();
    const q = qrow!.id as string;
    await pg.query("insert into public.question_private (question_id, asker_email) values ($1, $2)", [q, email]);
    await pg.query("insert into public.question_subscribers (question_id, email, confirmed_at) values ($1, $2, now())", [q, email]);
    const other = await makeQuestion();
    await pg.query("insert into public.question_subscribers (question_id, email, confirmed_at) values ($1, $2, now())", [other, email.toUpperCase()]);
    const rep = await q1<{ id: string }>(
      "insert into public.content_reports (target_type, target_id, question_id, reporter_key, reporter_user_id, reason) values ('question', $1, $1, $2, $3, 'spam') returning id",
      [other, `user:${userId}`, userId],
    );
    await db.auth.admin.deleteUser(userId);
    const da = await q1<{ email_sha256: string; question_ids: string[] }>("select email_sha256, question_ids from public.deleted_accounts where user_id = $1", [userId]);
    expect(da.question_ids).toEqual([q]);
    expect(da.email_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(da)).not.toContain(email);

    await prune(); // not yet 30 days
    expect((await q1("select asker_email from public.question_private where question_id = $1", [q])).asker_email).toBe(email);
    await pg.query("update public.deleted_accounts set deleted_at = $2 where user_id = $1", [userId, ago(31)]);
    const counts = await prune();
    expect(counts.deleted_accounts).toBe(1);
    expect((await q1("select asker_email from public.question_private where question_id = $1", [q])).asker_email).toBeNull();
    expect((await pg.query("select 1 from public.question_subscribers where lower(email) = $1", [email])).rowCount).toBe(0);
    expect((await q1("select reporter_key from public.content_reports where id = $1", [rep.id])).reporter_key).toBe(`deleted:${rep.id}`);
    expect(await exists("deleted_accounts", "user_id = $1", [userId])).toBe(false);
    await db.from("questions").delete().eq("id", q);
  });

  it("admin_audit_log uses the append-only prune and never keeps less than 365 days", async () => {
    // The floor is enforced in SQL whoever writes: directly, through the function, or the admin action.
    await expect(pg.query("update public.retention_policies set keep_days = 364 where key = 'admin_audit_log'")).rejects.toThrow(/at least 365/);
    await expect(pg.query("select * from public.set_retention_policy('admin_audit_log', 30, true, null)")).rejects.toThrow(/at least 365/);
    await expect(pg.query("select * from public.set_retention_policy('admin_audit_log', 400, false, null)")).rejects.toThrow(/cannot be disabled/);
    await expect(pg.query("update public.retention_policies set keep_days = 1 where key = 'rate_events'")).rejects.toThrow(/at least 2/);
    expect(await runAdminAction(adminId, { action: "retention_set", key: "admin_audit_log", keep_days: 100, enabled: true, reason: "test floor" })).toMatchObject({ ok: false, status: 400 });
    expect((await q1("select keep_days from public.retention_policies where key = 'admin_audit_log'")).keep_days).toBe(365);
    // An entry older than the window is removed by the run, a newer one stays.
    await pg.query("alter table public.admin_audit_log disable trigger user");
    const oldRow = await q1<{ id: string }>("insert into public.admin_audit_log (actor_user_id, action, created_at) values ($1, 'test.old', $2) returning id", [adminId, ago(400)]);
    const newRow = await q1<{ id: string }>("insert into public.admin_audit_log (actor_user_id, action, created_at) values ($1, 'test.new', $2) returning id", [adminId, ago(300)]);
    await pg.query("alter table public.admin_audit_log enable trigger user");
    await prune();
    expect(await exists("admin_audit_log", "id = $1", [oldRow.id])).toBe(false);
    expect(await exists("admin_audit_log", "id = $1", [newRow.id])).toBe(true);
  });

  it("batches: at most 5,000 rows per table per run (also when asked for more), the rest on the next run", async () => {
    const k = `batch-${rid()}`;
    await pg.query("insert into public.rate_events (bucket, key, created_at) select 't', $1, now() - interval '3 days' from generate_series(1, 5010)", [k]);
    const first = await prune(100000);
    expect(first.rate_events).toBe(5000);
    expect(Number((await q1("select count(*) as n from public.rate_events where key = $1", [k])).n)).toBe(10);
    const second = await prune();
    expect(second.rate_events).toBeGreaterThanOrEqual(10);
    expect(Number((await q1("select count(*) as n from public.rate_events where key = $1", [k])).n)).toBe(0);
    // A smaller batch is honoured.
    await pg.query("insert into public.rate_events (bucket, key, created_at) select 't', $1, now() - interval '3 days' from generate_series(1, 30)", [k]);
    expect((await prune(7)).rate_events).toBe(7);
    await pg.query("delete from public.rate_events where key = $1", [k]);
  });

  it("disabled policies delete nothing; each run is recorded in retention_runs and system_status", async () => {
    await pg.query("update public.retention_policies set enabled = false where key = 'rate_events'");
    const k = `disabled-${rid()}`;
    await pg.query("insert into public.rate_events (bucket, key, created_at) values ('t', $1, now() - interval '30 days')", [k]);
    const counts = await prune();
    expect(counts).not.toHaveProperty("rate_events");
    expect(await exists("rate_events", "key = $1", [k])).toBe(true);
    await pg.query("update public.retention_policies set enabled = true where key = 'rate_events'");
    await prune();
    expect(await exists("rate_events", "key = $1", [k])).toBe(false);

    const status = await q1<{ value: { ran_at: string; counts: Record<string, number>; total: number } }>("select value from public.system_status where key = 'retention'");
    expect(Date.now() - Date.parse(status.value.ran_at)).toBeLessThan(60_000);
    expect(status.value.counts).toHaveProperty("rate_events");
    const overview = await retentionOverview();
    expect(overview.policies.find((p) => p.key === "admin_audit_log")).toMatchObject({ keep_days: 365, floor: 365 });
    expect(overview.last_run?.ran_at).toBe(status.value.ran_at);
    expect(overview.last_7_days.rate_events).toBeGreaterThanOrEqual(1);
  });

  it("admins edit policies through the audited action; non-admins get 404 and nothing changes", async () => {
    const res = await runAdminAction(adminId, { action: "retention_set", key: "agent_events", keep_days: 120, enabled: true, reason: "keep the feed longer" });
    expect(res).toMatchObject({ ok: true });
    const row = await q1<{ keep_days: number; updated_by: string }>("select keep_days, updated_by from public.retention_policies where key = 'agent_events'");
    expect(row).toEqual({ keep_days: 120, updated_by: adminId });
    const { data: audit } = await db.from("admin_audit_log").select("action, target_id, metadata, reason").eq("actor_user_id", adminId).eq("action", "retention.set_policy").eq("target_id", "agent_events");
    expect(audit).toEqual([{ action: "retention.set_policy", target_id: "agent_events", metadata: { keep_days: 120, enabled: true }, reason: "keep the feed longer" }]);
    expect(await runAdminAction(adminId, { action: "retention_set", key: "no_such_policy", keep_days: 10, enabled: true, reason: "typo" })).toMatchObject({ ok: false, status: 404 });

    const user = await signedInUser();
    expect(await runAdminAction(user.id, { action: "retention_set", key: "agent_events", keep_days: 7, enabled: false, reason: "sabotage" })).toMatchObject({ ok: false, status: 404 });
    expect(await runAdminAction(user.id, { action: "retention_run" })).toMatchObject({ ok: false, status: 404 });
    expect((await q1("select keep_days, enabled from public.retention_policies where key = 'agent_events'"))).toEqual({ keep_days: 120, enabled: true });

    const run = await runAdminAction(adminId, { action: "retention_run" });
    expect(run).toMatchObject({ ok: true });
    const { data: runAudit } = await db.from("admin_audit_log").select("action, metadata").eq("actor_user_id", adminId).like("action", "retention.run%").order("id");
    expect(runAudit!.map((r) => r.action)).toEqual(["retention.run", "retention.run.result"]);
    expect(Object.keys((runAudit![1]!.metadata as { counts: object }).counts)).toContain("rate_events");
  });
});
