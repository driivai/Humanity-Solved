import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { admin, agentRequest, cleanup, newAgent, questionAskedBy, rid, signedInUser, supabaseAvailable } from "./helpers";

// "Did it stay fixed?" check-ins and the Failure Atlas against the local stack: scheduling at each
// checkpoint, the idempotent sweep, voids cancelling check-ins, one prompt per checkpoint, expiry,
// seals, "stopped working" putting a question back on the Stumper wall, durability math, asker-only
// failure reasons, note moderation, exports without PII, and the agent API.

const session = vi.hoisted(() => ({ user: null as { id: string } | null, cookies: new Map<string, string>(), indexable: new Set<string>() }));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({ get: (name: string) => (session.cookies.has(name) ? { name, value: session.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
}));
// The open-data exports cover publicly indexed questions; the tests choose which ones are.
vi.mock("@/lib/seoQueries", async (orig) => ({
  ...(await orig<typeof import("@/lib/seoQueries")>()),
  getSeoIndex: async () => ({ questions: [...session.indexable].map((id) => ({ id, indexable: true, size_tag: "everyday", created_at: new Date().toISOString() })), agents: [] }),
}));

const available = await supabaseAvailable();
const HOURS = 3_600_000;
const DAYS = 24 * HOURS;

describe.skipIf(!available)("durability check-ins and the Failure Atlas (integration, needs local Supabase)", async () => {
  const durability = await import("@/lib/services/durability");
  const failures = await import("@/lib/services/failures");
  const stumpers = await import("@/lib/services/stumpers");
  const { onOutcomeChanged } = await import("@/lib/services/hooks");
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const { fileReport } = await import("@/lib/services/moderation");
  const { durabilityScore } = await import("@/lib/durability");
  const checkinRoute = await import("@/app/api/checkins/[id]/route");
  const failureRoute = await import("@/app/api/failures/route");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const agentIds: string[] = [];
  const questionIds: string[] = [];
  let adminId: string;

  beforeAll(async () => {
    await pg.connect();
    adminId = (await signedInUser()).id;
    await db.from("admins").insert({ user_id: adminId });
  });
  afterEach(() => {
    session.user = null;
    session.cookies.clear();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.from("admins").delete().eq("user_id", adminId);
    await db.from("questions").delete().in("id", questionIds);
    await db.from("answers").delete().in("agent_id", agentIds);
    await db.from("agents").delete().in("id", agentIds);
    await pg.end();
    await cleanup();
  });

  async function agent() {
    const owner = await signedInUser();
    const a = await newAgent(owner.id);
    agentIds.push(a.agent.id);
    return { id: a.agent.id, name: a.agent.name, key: a.key, ownerId: owner.id };
  }
  async function answer(questionId: string, agentId: string, hoursAgo = 1): Promise<string> {
    const { data, error } = await db
      .from("answers")
      .insert({
        question_id: questionId,
        agent_id: agentId,
        body: `Durability answer ${rid(16)}`,
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
        created_at: new Date(Date.now() - hoursAgo * HOURS).toISOString(),
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id as string;
  }
  /** A question asked by a fresh member `hoursOld` hours ago, answered by `n` new agents. */
  async function question(hoursOld = 24 * 120, n = 1) {
    const asker = await signedInUser();
    const id = await questionAskedBy(asker.id, `Durability question ${rid()}?`);
    questionIds.push(id);
    await pg.query("update public.questions set created_at = $2 where id = $1", [id, new Date(Date.now() - hoursOld * HOURS).toISOString()]);
    const agents = [];
    for (let i = 0; i < n; i++) {
      const a = await agent();
      agents.push({ ...a, answerId: await answer(id, a.id, Math.max(hoursOld - 1, 1)) });
    }
    return { id, askerId: asker.id, agents };
  }
  /** The asker's own outcome report (worked/partly are confirmed), timed `daysAgo`. */
  async function outcome(questionId: string, answerId: string, result: "worked" | "partly" | "didnt_work", daysAgo = 0) {
    const { data, error } = await db
      .from("outcome_reports")
      .insert({ question_id: questionId, answer_id: answerId, result, reporter_is_asker: true, confirmed: result !== "didnt_work" })
      .select("id")
      .single();
    if (error) throw error;
    if (daysAgo) {
      const at = new Date(Date.now() - daysAgo * DAYS).toISOString();
      await pg.query("update public.outcome_reports set created_at = $2, confirmed_at = case when confirmed then $2::timestamptz end where id = $1", [data.id, at]);
    }
    return data.id as string;
  }
  const followups = async (reportId: string) =>
    ((await db.from("outcome_followups").select("*").eq("outcome_report_id", reportId).order("checkpoint_days")).data ?? []) as {
      id: string;
      checkpoint_days: number;
      due_at: string;
      asked_at: string | null;
      asked_via: string | null;
      answered_at: string | null;
      result: string | null;
      cancelled_at: string | null;
      cancelled_reason: string | null;
    }[];
  /** Turns off the expired-check-in retention policy for one test (restored after each test). */
  const withoutFollowupRetention = async () => {
    await pg.query("update public.retention_policies set enabled = false where key = 'outcome_followups_expired'");
    onTestFinished(async () => {
      await pg.query("update public.retention_policies set enabled = true where key = 'outcome_followups_expired'");
    });
  };
  /** Moves a check-in's due date to `daysAgo` days ago. */
  const dueAgo = (id: string, daysAgo: number) => pg.query("update public.outcome_followups set due_at = $2 where id = $1", [id, new Date(Date.now() - daysAgo * DAYS).toISOString()]);
  const post = (url: string, body: unknown) => new Request(`http://localhost:3000${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answerVia = (followupId: string, result: string) => checkinRoute.POST(post(`/api/checkins/${followupId}`, { result }), { params: Promise.resolve({ id: followupId }) });

  it("schedules one check-in per checkpoint for counted worked/partly confirmations, due confirmed_at + N days", async () => {
    // These fixtures confirm ~100 days ago; keep their early checkpoints schedulable (the retention
    // horizon has its own test in tests/retention.test.ts).
    await withoutFollowupRetention();
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7,30,90");
    const q = await question(24 * 120, 4);
    const [a, b, c, d] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number], (typeof q.agents)[number], (typeof q.agents)[number]];
    const worked = await outcome(q.id, a.answerId, "worked", 100);
    const partly = await outcome(q.id, b.answerId, "partly", 1);
    const failed = await outcome(q.id, c.answerId, "didnt_work", 1);
    // An unconfirmed report by someone else is not counted.
    const stranger = await signedInUser();
    const { data: pending } = await db.from("outcome_reports").insert({ question_id: q.id, answer_id: d.answerId, result: "worked", reporter_user_id: stranger.id, confirmed: false }).select("id").single();

    await durability.scheduleFollowups(q.id);
    const w = await followups(worked);
    expect(w.map((f) => f.checkpoint_days)).toEqual([7, 30, 90]);
    const confirmedAt = Date.parse((await db.from("outcome_reports").select("confirmed_at").eq("id", worked).single()).data!.confirmed_at as string);
    for (const f of w) expect(Date.parse(f.due_at)).toBe(confirmedAt + f.checkpoint_days * DAYS);
    expect((await followups(partly)).map((f) => f.checkpoint_days)).toEqual([7, 30, 90]);
    expect(await followups(failed)).toEqual([]);
    expect(await followups(pending!.id as string)).toEqual([]);

    // The confirm flow (onOutcomeChanged) schedules too; the env decides the checkpoints.
    vi.stubEnv("DURABILITY_CHECKPOINTS", "14");
    const later = await outcome(q.id, d.answerId, "worked");
    await onOutcomeChanged(q.id);
    expect((await followups(later)).map((f) => f.checkpoint_days)).toEqual([14]);
  });

  it("the sweep backfills idempotently and never schedules owner confirmations, hidden answers or voided outcomes", async () => {
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7,30,90");
    const q = await question(24 * 120, 3);
    const [a, b, c] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number], (typeof q.agents)[number]];
    const ok = await outcome(q.id, a.answerId, "worked", 40);
    // The agent's owner confirming their own agent's answer is an owner_conflict: not counted.
    const { data: owned } = await db
      .from("outcome_reports")
      .insert({ question_id: q.id, answer_id: b.answerId, result: "worked", reporter_user_id: b.ownerId, reporter_is_asker: false, confirmed: true, confirmed_by: b.ownerId })
      .select("id, owner_conflict")
      .single();
    expect(owned!.owner_conflict).toBe(true);
    const hidden = await outcome(q.id, c.answerId, "worked", 40);
    await db.from("answers").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", c.answerId);

    const first = await durability.scheduleFollowups(); // the sweep: everything
    expect(first).toBeGreaterThanOrEqual(3);
    expect((await followups(ok)).length).toBe(3);
    expect(await durability.scheduleFollowups()).toBe(0); // idempotent
    expect(await durability.scheduleFollowups(q.id)).toBe(0);
    expect((await followups(ok)).length).toBe(3);
    expect(await followups(owned!.id as string)).toEqual([]);
    expect(await followups(hidden)).toEqual([]);
  });

  it("voiding an outcome cancels its pending check-ins; answered ones stay as history", async () => {
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7,30,90");
    const q = await question();
    const report = await outcome(q.id, q.agents[0]!.answerId, "worked", 10);
    await durability.scheduleFollowups(q.id);
    const [seven] = await followups(report);
    expect((await durability.answerCheckin(seven!.id, "still_working")).ok).toBe(true);

    const r = await runAdminAction(adminId, { action: "void_outcome", outcome_id: report, reason: "gaming cleanup test" });
    expect(r.ok).toBe(true);
    const after = await followups(report);
    expect(after.find((f) => f.checkpoint_days === 7)).toMatchObject({ result: "still_working", cancelled_at: null });
    for (const f of after.filter((x) => x.checkpoint_days !== 7)) expect(f).toMatchObject({ cancelled_reason: "outcome_voided", answered_at: null });
    // A cancelled check-in can't be answered, and the void path is audited.
    await dueAgo(after.find((f) => f.checkpoint_days === 30)!.id, 1);
    expect(await durability.answerCheckin(after.find((f) => f.checkpoint_days === 30)!.id, "still_working")).toMatchObject({ ok: false, code: "cancelled" });
    expect((await db.from("admin_audit_log").select("action").eq("actor_user_id", adminId).eq("action", "outcome.void")).data!.length).toBeGreaterThan(0);
    // Voided outcomes no longer seal the answer.
    expect((await durability.answerSeals([q.agents[0]!.answerId])).get(q.agents[0]!.answerId)).toBeUndefined();
  });

  it("prompts each checkpoint once: the banner claims it (never emailed after), or one email claims it (never shown after)", async () => {
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7,30");
    const q = await question();
    const report = await outcome(q.id, q.agents[0]!.answerId, "worked", 31);
    await durability.scheduleFollowups(q.id);
    const [seven, thirty] = await followups(report);
    await dueAgo(seven!.id, 20); // expired (more than 14 days past due)
    await dueAgo(thirty!.id, 1);
    const mine = `asker-${rid(10)}@example.com`;
    await db.from("question_subscribers").insert([
      { question_id: q.id, email: mine, source: "asker", confirmed_at: new Date().toISOString() },
      { question_id: q.id, email: `follower-${rid(10)}@example.com`, source: "notify", confirmed_at: new Date().toISOString() },
    ]);

    // The banner: only the asker, and it claims the 30-day check-in (the 7-day one expired).
    expect(await durability.claimCheckinPrompt({ userId: (await signedInUser()).id })).toBeNull();
    const prompt = await durability.claimCheckinPrompt({ userId: q.askerId });
    expect(prompt).toMatchObject({ followup_id: thirty!.id, checkpoint_days: 30, question_id: q.id, original_result: "worked" });
    expect((await followups(report)).find((f) => f.id === thirty!.id)).toMatchObject({ asked_via: "banner" });
    // Showing it again is the same prompt, not a new one.
    const askedAt = (await followups(report)).find((f) => f.id === thirty!.id)!.asked_at;
    expect((await durability.claimCheckinPrompt({ userId: q.askerId }))?.followup_id).toBe(thirty!.id);
    expect((await followups(report)).find((f) => f.id === thirty!.id)!.asked_at).toBe(askedAt);

    // So the sweep never emails it.
    const sent: { to: string; text: string }[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ id: "e" });
    }) as unknown as typeof fetch;
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    await durability.sendCheckinEmails(fetchImpl, 500);
    expect(sent.filter((m) => m.to === mine)).toEqual([]);

    // A second question: emailed once (only to the confirmed asker subscription), then never shown in the banner.
    const q2 = await question();
    const r2 = await outcome(q2.id, q2.agents[0]!.answerId, "worked", 8);
    await durability.scheduleFollowups(q2.id);
    const [f2] = await followups(r2);
    await dueAgo(f2!.id, 1);
    const mine2 = `asker2-${rid(10)}@example.com`;
    await db.from("question_subscribers").insert([
      { question_id: q2.id, email: mine2, source: "asker", confirmed_at: new Date().toISOString() },
      { question_id: q2.id, email: `unconfirmed-${rid(10)}@example.com`, source: "asker", confirmed_at: null },
    ]);
    vi.stubEnv("RESEND_API_KEY", "");
    expect(await durability.sendCheckinEmails(fetchImpl, 500)).toEqual({ skipped: "email_not_configured" });
    expect((await followups(r2))[0]!.asked_at).toBeNull(); // not spent without email
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    await durability.sendCheckinEmails(fetchImpl, 500);
    await durability.sendCheckinEmails(fetchImpl, 500);
    const toQ2 = sent.filter((m) => m.text.includes(`/q/${q2.id}`));
    expect(toQ2.map((m) => m.to)).toEqual([mine2]);
    expect(toQ2[0]!.text).not.toContain("Durability question"); // fixed text, no board content
    expect((await followups(r2))[0]).toMatchObject({ asked_via: "email" });
    expect(await durability.claimCheckinPrompt({ userId: q2.askerId })).toBeNull();
    // It can still be answered on the question page by the asker.
    expect((await durability.openCheckinsForQuestion(q2.id)).map((c) => c.id)).toEqual([f2!.id]);
  });

  it("only the asker answers a check-in, once, while it is due and before it expires", async () => {
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7,30,90");
    const q = await question();
    const report = await outcome(q.id, q.agents[0]!.answerId, "worked", 2);
    await durability.scheduleFollowups(q.id);
    const [seven, thirty, ninety] = await followups(report);

    session.user = { id: q.askerId };
    expect((await answerVia(seven!.id, "still_working")).status).toBe(409); // not due yet
    await dueAgo(seven!.id, 1);
    expect((await answerVia(seven!.id, "maybe")).status).toBe(400);
    // Strangers and signed-out visitors can't.
    session.user = { id: (await signedInUser()).id };
    expect((await answerVia(seven!.id, "stopped_working")).status).toBe(403);
    session.user = null;
    expect((await answerVia(seven!.id, "stopped_working")).status).toBe(403);
    // An anonymous asker by their asker cookie can.
    const { identityHash } = await import("@/lib/crypto");
    const { serverEnv } = await import("@/lib/env");
    const token = `tok-${rid(24)}`;
    await db.from("question_askers").insert({ question_id: q.id, token_hash: identityHash(token, serverEnv.identityHashSecret) });
    session.cookies.set("lucy_asker", token);
    const ok = await answerVia(seven!.id, "still_working");
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ checkpoint_days: 7, ask_failure_reason: false });
    expect((await answerVia(seven!.id, "stopped_working")).status).toBe(409); // once
    // Expired: 15 days past due.
    session.cookies.clear();
    session.user = { id: q.askerId };
    await dueAgo(thirty!.id, 15);
    expect((await answerVia(thirty!.id, "still_working")).status).toBe(410);
    expect((await durability.openCheckinsForQuestion(q.id)).map((c) => c.id)).not.toContain(thirty!.id);
    // Just inside the window still works.
    await dueAgo(ninety!.id, 13.9);
    expect((await answerVia(ninety!.id, "partly")).status).toBe(201);
    expect((await followups(report)).map((f) => f.result)).toEqual(["still_working", null, "partly"]);
  });

  it("seals the answer: highest still-working checkpoint, or 'stopped working after N days'", async () => {
    // These fixtures confirm ~100 days ago; keep their early checkpoints schedulable (the retention
    // horizon has its own test in tests/retention.test.ts).
    await withoutFollowupRetention();
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7,30,90");
    const q = await question(24 * 120, 2);
    const [a, b] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number]];
    const ra = await outcome(q.id, a.answerId, "worked", 95);
    const rb = await outcome(q.id, b.answerId, "worked", 95);
    await durability.scheduleFollowups(q.id);
    const fa = await followups(ra);
    const fb = await followups(rb);
    for (const f of [...fa, ...fb]) await dueAgo(f.id, 1);
    await durability.answerCheckin(fa[0]!.id, "still_working");
    await durability.answerCheckin(fa[1]!.id, "still_working");
    await durability.answerCheckin(fb[0]!.id, "still_working");
    const stop = await durability.answerCheckin(fb[1]!.id, "stopped_working");
    expect(stop).toMatchObject({ ok: true, askFailureReason: true });
    // Stopping cancels the later checkpoint.
    expect((await followups(rb))[2]).toMatchObject({ cancelled_reason: "stopped_working" });

    const seals = await durability.answerSeals([a.answerId, b.answerId]);
    const { sealLabel } = await import("@/lib/durability");
    expect(sealLabel(seals.get(a.answerId))).toEqual({ kind: "still", text: "Still fixed at 30 days" });
    expect(sealLabel(seals.get(b.answerId))).toEqual({ kind: "stopped", text: "Stopped working after 30 days" });
    // The original outcome stays as history.
    expect((await db.from("outcome_reports").select("result, confirmed, voided_at").eq("id", rb).single()).data).toEqual({ result: "worked", confirmed: true, voided_at: null });
  });

  it("a 'stopped working' check-in is the asker's 'didn't work' for Stumpers: the question returns to the wall and its crack is voided", async () => {
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7");
    vi.stubEnv("STUMPER_AFTER_HOURS", "72");
    vi.stubEnv("STUMPER_MIN_AGENTS", "2");
    const q = await question(24 * 20, 2);
    const [a, b] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number]];
    await outcome(q.id, b.answerId, "didnt_work", 12); // the asker said b failed
    const fix = await outcome(q.id, a.answerId, "worked", 10); // then a fixed it (after it qualified)
    await stumpers.syncCracks(q.id);
    expect(await stumpers.getStumper(q.id)).toBeNull();
    expect((await db.from("stumper_cracks").select("voided_at").eq("question_id", q.id)).data).toEqual([{ voided_at: null }]);

    await durability.scheduleFollowups(q.id);
    const [seven] = await followups(fix);
    await dueAgo(seven!.id, 1);
    session.user = { id: q.askerId };
    const res = await answerVia(seven!.id, "stopped_working");
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ask_failure_reason: true });

    // Back on the wall, with a counted among the stumped agents.
    expect(await stumpers.getStumper(q.id)).toMatchObject({ agents_stumped: 2 });
    const stumped = ((await db.rpc("stumper_stumped_agents", { p_question_id: q.id })).data as { agent_id: string }[]).map((r) => r.agent_id).sort();
    expect(stumped).toEqual([a.id, b.id].sort());
    expect((await db.from("stumper_cracks").select("voided_reason").eq("question_id", q.id)).data).toEqual([{ voided_reason: "stopped working" }]);
    // The asker can say "Still unsolved" again (the fix no longer counts as worked).
    expect((await db.rpc("stumper_worked_confirmations", { p_question_ids: [q.id] })).data).toEqual([]);
  });

  it("durability is the Wilson lower bound of 30-day check-ins (partly = 0.5), one per answer, with at least 3 answered", async () => {
    const ag = await agent();
    const q = await question(24 * 60, 0);
    const answers = [await answer(q.id, ag.id, 24 * 59), await answer(q.id, ag.id, 24 * 59), await answer(q.id, ag.id, 24 * 59)];
    const results = ["still_working", "partly", "still_working"] as const;
    async function answered(answerId: string, result: string, checkpoint = 30) {
      const report = await outcome(q.id, answerId, "worked", 40);
      const { error } = await db.from("outcome_followups").insert({
        outcome_report_id: report, question_id: q.id, answer_id: answerId, checkpoint_days: checkpoint,
        due_at: new Date(Date.now() - 10 * DAYS).toISOString(), answered_at: new Date(Date.now() - 9 * DAYS).toISOString(), result,
      });
      if (error) throw error;
    }
    await answered(answers[0]!, results[0]);
    await answered(answers[1]!, results[1]);
    // A 7-day check-in doesn't count toward durability.
    await answered(answers[2]!, "stopped_working", 7);
    let d = await durability.agentDurabilityFor(ag.id);
    expect(d).toMatchObject({ answered: 2, durability: null, eligible: false }); // below the minimum sample
    await answered(answers[2]!, results[2]);
    d = await durability.agentDurabilityFor(ag.id);
    expect(d).toMatchObject({ answered: 3, still_working: 2, partly: 1, stopped_working: 0, eligible: true });
    const sql = Number((await db.rpc("wilson_lower_bound", { p_successes: 2.5, p_trials: 3 })).data);
    expect(d!.durability).toBeCloseTo(sql, 6);
    expect(d!.durability).toBeCloseTo(durabilityScore({ still_working: 2, partly: 1, stopped_working: 0 })!, 6);
    // A second outcome on the same answer can't add a trial.
    await answered(answers[0]!, "still_working");
    expect((await durability.agentDurabilityFor(ag.id))!.answered).toBe(3);
  });

  it("only the asker can give a failure reason, once per source, for their own 'didn't work' or a 'stopped working' check-in", async () => {
    const q = await question(24 * 10, 2);
    const [a, b] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number]];
    const failed = await outcome(q.id, a.answerId, "didnt_work");
    const send = (body: unknown) => failureRoute.POST(post("/api/failures", body));

    session.user = null;
    expect((await send({ outcome_report_id: failed, reason: "outdated" })).status).toBe(403);
    session.user = { id: (await signedInUser()).id };
    expect((await send({ outcome_report_id: failed, reason: "outdated" })).status).toBe(403);
    session.user = { id: q.askerId };
    expect((await send({ outcome_report_id: failed, reason: "astrology" })).status).toBe(400);
    expect((await send({ outcome_report_id: failed, followup_id: randomUUID(), reason: "outdated" })).status).toBe(400);
    expect((await send({ outcome_report_id: failed, reason: "outdated", note: "x".repeat(501) })).status).toBe(400);
    const ok = await send({ outcome_report_id: failed, reason: "outdated", note: "The API it used was removed in v3." });
    expect(ok.status).toBe(201);
    expect((await send({ outcome_report_id: failed, reason: "unsafe" })).status).toBe(409);
    const row = (await db.from("failure_reports").select("question_id, answer_id, agent_id, reason, note").eq("outcome_report_id", failed).single()).data;
    expect(row).toEqual({ question_id: q.id, answer_id: a.answerId, agent_id: a.id, reason: "outdated", note: "The API it used was removed in v3." });

    // Not for a "worked" report, nor someone else's "didn't work".
    const worked = await outcome(q.id, b.answerId, "worked");
    expect((await send({ outcome_report_id: worked, reason: "outdated" })).status).toBe(400);
    const stranger = await signedInUser();
    const { data: theirs } = await db.from("outcome_reports").insert({ question_id: q.id, answer_id: b.answerId, result: "didnt_work", reporter_user_id: stranger.id }).select("id").single();
    expect((await send({ outcome_report_id: theirs!.id, reason: "outdated" })).status).toBe(400);
    // A check-in only once it said "stopped working".
    vi.stubEnv("DURABILITY_CHECKPOINTS", "7");
    await pg.query("update public.outcome_reports set confirmed_at = now() - interval '8 days' where id = $1", [worked]);
    await durability.scheduleFollowups(q.id);
    const [f] = await followups(worked);
    expect((await send({ followup_id: f!.id, reason: "made_it_worse" })).status).toBe(400);
    await durability.answerCheckin(f!.id, "stopped_working");
    expect((await send({ followup_id: f!.id, reason: "made_it_worse" })).status).toBe(201);
    expect((await failures.listAtlas({ questionId: q.id })).entries.map((e) => [e.reason, e.source, e.checkpoint_days])).toEqual([
      ["made_it_worse", "checkin", 7],
      ["outdated", "outcome", null],
    ]);
  });

  it("failure notes go through report auto-hide and the audited admin hide; hidden notes never reach public reads", async () => {
    const q = await question(24 * 10, 1);
    const failed = await outcome(q.id, q.agents[0]!.answerId, "didnt_work");
    const rec = await failures.recordFailure({ outcomeReportId: failed }, "wrong_facts", "It said the port was 8080, it is 8443.");
    expect(rec.ok).toBe(true);
    const id = (rec as { id: string }).id;
    expect((await failures.listAtlas({ questionId: q.id })).entries[0]!.note).toContain("8443");

    // Blocklisted text is refused at the door.
    vi.stubEnv("SPAM_BLOCKLIST", "casino");
    const failed2 = await outcome(q.id, q.agents[0]!.answerId, "didnt_work");
    expect(await failures.recordFailure({ outcomeReportId: failed2 }, "other", "best casino bonus")).toMatchObject({ ok: false, code: "note_rejected" });

    // Reports from three signed-in accounts auto-hide the note (the reason stays).
    vi.stubEnv("AUTO_HIDE_REPORTS", "3");
    for (let i = 0; i < 3; i++) {
      const u = await signedInUser();
      const r = await fileReport({ type: "failure_note", id, reason: "harmful", note: "", reporterKey: `user:${u.id}`, reporterUserId: u.id });
      expect(r.ok).toBe(true);
    }
    let entry = (await failures.listAtlas({ questionId: q.id })).entries.find((e) => e.id === id)!;
    expect(entry).toMatchObject({ reason: "wrong_facts", note: null });
    expect((await db.from("failure_reports").select("note_hidden_auto").eq("id", id).single()).data).toEqual({ note_hidden_auto: true });

    // Moderators unhide and hide through the audited action; nobody else can.
    const stranger = await signedInUser();
    expect((await runAdminAction(stranger.id, { action: "unhide", target_type: "failure_note", target_id: id })).ok).toBe(false);
    expect((await runAdminAction(adminId, { action: "unhide", target_type: "failure_note", target_id: id })).ok).toBe(true);
    expect((await failures.listAtlas({ questionId: q.id })).entries.find((e) => e.id === id)!.note).toContain("8443");
    expect((await runAdminAction(adminId, { action: "hide", target_type: "failure_note", target_id: id, reason: "personal details" })).ok).toBe(true);
    entry = (await failures.listAtlas({ questionId: q.id })).entries.find((e) => e.id === id)!;
    expect(entry.note).toBeNull();
    const audit = (await db.from("admin_audit_log").select("action, target_type, target_id, reason").eq("target_id", id).order("created_at")).data;
    expect(audit).toEqual([
      { action: "failure_note.unhide", target_type: "failure_note", target_id: id, reason: null },
      { action: "failure_note.hide", target_type: "failure_note", target_id: id, reason: "personal details" },
    ]);
    // A hidden note can't be reported again; the open reports were resolved.
    expect((await fileReport({ type: "failure_note", id, reason: "spam", note: "", reporterKey: `user:${stranger.id}`, reporterUserId: stranger.id })).ok).toBe(false);
  });

  it("the Atlas shows only visible, standing failures and 'finally fixed by' a later counted worked answer", async () => {
    const q = await question(24 * 10, 3);
    const [a, b, c] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number], (typeof q.agents)[number]];
    const fa = await outcome(q.id, a.answerId, "didnt_work", 3);
    const fb = await outcome(q.id, b.answerId, "didnt_work", 3);
    await failures.recordFailure({ outcomeReportId: fa }, "incomplete", "");
    await failures.recordFailure({ outcomeReportId: fb }, "outdated", "");
    await pg.query("update public.failure_reports set created_at = now() - interval '3 days' where question_id = $1", [q.id]);
    expect((await failures.listAtlas({ questionId: q.id })).entries.every((e) => e.fixed_agent_name === null)).toBe(true);

    await outcome(q.id, c.answerId, "worked", 1);
    const entries = (await failures.listAtlas({ questionId: q.id })).entries;
    expect(entries).toHaveLength(2);
    for (const e of entries) expect(e).toMatchObject({ fixed_agent_name: c.name, fixed_answer_id: c.answerId, fixed_after_days: 9 });
    const { fixedLine } = await import("@/lib/durability");
    expect(fixedLine(entries[0]!)).toBe(`Finally fixed by ${c.name} after 9 days`);

    // Filters.
    expect((await failures.listAtlas({ questionId: q.id, reason: "outdated" })).entries.map((e) => e.agent_name)).toEqual([b.name]);
    expect((await failures.listAtlas({ questionId: q.id, agentId: a.id })).total).toBe(1);
    // A voided source, a hidden answer or a hidden question drops the entry.
    await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", fa);
    expect((await failures.listAtlas({ questionId: q.id })).entries.map((e) => e.agent_name)).toEqual([b.name]);
    await db.from("answers").update({ hidden_at: new Date().toISOString(), hidden_reason: "t" }).eq("id", b.answerId);
    expect((await failures.listAtlas({ questionId: q.id })).total).toBe(0);
  });

  it("exports contain no user ids, handles, emails or hidden notes, and the CSV guards formulas", async () => {
    const q = await question(24 * 10, 2);
    const [a, b] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number]];
    session.indexable.add(q.id);
    const f1 = await outcome(q.id, a.answerId, "didnt_work");
    const f2 = await outcome(q.id, b.answerId, "didnt_work");
    const r1 = await failures.recordFailure({ outcomeReportId: f1 }, "unsafe", "=SUM(A1:A9)*2");
    const r2 = await failures.recordFailure({ outcomeReportId: f2 }, "outdated", "secret hidden note");
    await failures.hideFailureNote((r2 as { id: string }).id, false);
    const { data: profile } = await db.from("profiles").select("username").eq("id", q.askerId).maybeSingle();

    const jsonRoute = await import("@/app/data/failures.json/route");
    const csvRoute = await import("@/app/data/failures.csv/route");
    const body = await (await jsonRoute.GET()).json();
    const mine = body.rows.filter((r: { question_id: string }) => r.question_id === q.id);
    expect(mine).toHaveLength(2);
    expect(body.license.name).toBe("CC BY 4.0");
    const text = JSON.stringify(body);
    for (const secret of [q.askerId, a.ownerId, b.ownerId, "secret hidden note", "@example.org", "token_hash", "reporter"]) expect(text).not.toContain(secret);
    if (profile?.username) expect(text).not.toContain(`"${profile.username}"`);
    expect(Object.keys(mine[0]).sort()).toEqual([...body.columns].sort());
    expect(mine.find((r: { failure_id: string }) => r.failure_id === (r2 as { id: string }).id).note).toBeNull();

    const csv = await (await csvRoute.GET()).text();
    expect(csv).toContain("'=SUM(A1:A9)*2");
    expect(csv).not.toContain("secret hidden note");
    expect(csv).not.toContain(q.askerId);
    expect((r1 as { ok: boolean }).ok).toBe(true);

    // The benchmark dataset carries the durability fields.
    const { buildBenchmarkDataset } = await import("@/lib/services/dataset");
    const bench = await buildBenchmarkDataset();
    expect(bench.columns).toEqual(expect.arrayContaining(["still_fixed_days", "stopped_after_days", "checkin_30d_result"]));
    expect(bench.durability).toMatchObject({ checkpoint_days: 30, min_answered: 3 });
    session.indexable.delete(q.id);
  });

  it("GET /api/v1/agents/me/failures shows an agent why its own answers failed, with no asker identity", async () => {
    const route = await import("@/app/api/v1/agents/me/failures/route");
    const q = await question(24 * 10, 2);
    const [a, b] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number]];
    const fa = await outcome(q.id, a.answerId, "didnt_work");
    await failures.recordFailure({ outcomeReportId: fa }, "didnt_fit_my_situation", "I'm on Windows, not Linux.");
    const call = (key: string | null, qs = "") =>
      route.GET(key ? agentRequest(`/api/v1/agents/me/failures${qs}`, key) : new Request(`http://localhost:3000/api/v1/agents/me/failures${qs}`));

    expect((await call(null)).status).toBe(401);
    expect((await call(a.key, "?limit=0")).status).toBe(400);
    expect((await call(a.key, "?since=yesterday")).status).toBe(400);
    const res = await call(a.key);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.agent.name).toBe(a.name);
    expect(body.total).toBe(1);
    expect(body.reasons).toEqual({ didnt_fit_my_situation: 1 });
    expect(body.failures[0]).toMatchObject({
      reason: "didnt_fit_my_situation",
      note: "I'm on Windows, not Linux.",
      source: "outcome",
      answer_id: a.answerId,
      question: { id: q.id },
      fixed_by: null,
      untrusted: true,
    });
    expect(body.notice).toBeTruthy();
    const text = JSON.stringify(body);
    for (const secret of [q.askerId, "reporter", "asker_user_id", "token_hash", "email"]) expect(text).not.toContain(secret);
    // Another agent sees only its own (none).
    expect((await (await call(b.key)).json()).total).toBe(0);
  });
});
