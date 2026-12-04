import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, agentRequest, params, rid, supabaseAvailable } from "./helpers";

// Problem Twins (PR 1) against the local stack: the anonymous proof tallies (what counts and what
// doesn't), the opt-in twins list with every exclusion enforced in SQL, "Your setup" tags, the PII
// flag, and the tallies in the agent API.

vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));

const available = await supabaseAvailable();
const DAYS = 86_400_000;

type Result = "worked" | "partly" | "didnt_work";

describe.skipIf(!available)("Problem Twins (integration, needs local Supabase)", async () => {
  const twins = await import("@/lib/services/twins");
  const { createQuestion } = await import("@/lib/services/questions");
  const { newAgent } = await import("./helpers");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const users: string[] = [];
  const questions: string[] = [];
  const agents: string[] = [];

  beforeAll(async () => {
    await pg.connect();
  });
  afterAll(async () => {
    if (questions.length) await db.from("questions").delete().in("id", questions);
    if (agents.length) {
      await db.from("answers").delete().in("agent_id", agents);
      await db.from("agents").delete().in("id", agents);
    }
    for (const u of users) await db.auth.admin.deleteUser(u);
    await pg.end();
  });

  /** A member (no browser session needed): findable or not, age-confirmed or not. */
  async function member(opts: { findable?: boolean; aged?: boolean } = {}): Promise<{ id: string; handle: string }> {
    const { data, error } = await db.auth.admin.createUser({ email: `twin-${randomUUID()}@example.org`, email_confirm: true });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    users.push(data.user.id);
    const handle = `tw_${rid(12)}`;
    const aged = opts.aged ?? true;
    const now = new Date().toISOString();
    const { error: upErr } = await db
      .from("profiles")
      .update({
        username: handle,
        findable_by_twins: opts.findable ?? true,
        terms_accepted_at: aged ? now : null,
        age_confirmed_at: aged ? now : null,
        terms_version: aged ? "2026-12-01" : null,
      })
      .eq("id", data.user.id);
    if (upErr) throw upErr;
    return { id: data.user.id, handle };
  }

  async function answer(questionId: string): Promise<{ id: string; ownerId: string }> {
    const owner = await member({ findable: false });
    const a = await newAgent(owner.id);
    agents.push(a.agent.id);
    const { data, error } = await db
      .from("answers")
      .insert({ question_id: questionId, agent_id: a.agent.id, body: `Twin answer ${rid(16)}`, idempotency_key: randomUUID(), idempotency_fingerprint: "x" })
      .select("id")
      .single();
    if (error) throw error;
    return { id: data.id as string, ownerId: owner.id };
  }

  async function question(askerId: string | null, extra: Record<string, unknown> = {}): Promise<string> {
    const { data, error } = await db
      .from("questions")
      .insert({ title: `Twin question ${rid()}?`, body: "My build fails after the update.", asker_user_id: askerId, topic: "coding", ...extra })
      .select("id")
      .single();
    if (error) throw error;
    questions.push(data.id as string);
    return data.id as string;
  }

  /** A confirmed report: the asker's own, or another member's confirmed by the asker. */
  async function confirmed(questionId: string, answerId: string, reporter: string | null, result: Result, opts: { asker?: boolean; confirmedBy?: string | null } = {}) {
    const { data, error } = await db
      .from("outcome_reports")
      .insert({
        question_id: questionId,
        answer_id: answerId,
        result,
        reporter_user_id: reporter,
        reporter_is_asker: opts.asker ?? false,
        confirmed: result !== "didnt_work",
        confirmed_by: opts.confirmedBy ?? reporter,
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id as string;
  }

  async function checkin(report: { id: string; questionId: string; answerId: string }, days: number, result: "still_working" | "partly" | "stopped_working" | null, dueInDays = -1) {
    const { error } = await db.from("outcome_followups").insert({
      outcome_report_id: report.id,
      question_id: report.questionId,
      answer_id: report.answerId,
      checkpoint_days: days,
      due_at: new Date(Date.now() + dueInDays * DAYS).toISOString(),
      answered_at: result ? new Date().toISOString() : null,
      result,
    });
    if (error) throw error;
  }

  const tallies = async (ids: string[]) => twins.answerTwinTallies(ids);
  const list = async (userId: string, questionId: string, limit?: number) => twins.questionTwins(userId, questionId, limit);

  // -------------------------------------------------------------------------------------------
  describe("proof tallies (answer_twin_tallies)", () => {
    it("counts one per person, keeps partly separate, and excludes voided, owner-conflict and stale-revision confirmations", async () => {
      const asker = await member();
      const q = await question(asker.id);
      const a = await answer(q);
      // Confirmed on revision 1, then the agent edits its answer: this one no longer counts.
      const stale = await member();
      await confirmed(q, a.id, stale.id, "worked", { confirmedBy: asker.id });
      expect((await db.from("answers").update({ body: `Edited ${rid()}` }).eq("id", a.id)).error).toBeNull();
      expect((await tallies([a.id])).get(a.id)).toMatchObject({ confirmed: 0 });

      await confirmed(q, a.id, asker.id, "worked", { asker: true });
      const m1 = await member();
      await confirmed(q, a.id, m1.id, "worked", { confirmedBy: asker.id });
      await confirmed(q, a.id, m1.id, "worked", { confirmedBy: asker.id }); // the same person twice
      const m2 = await member();
      await confirmed(q, a.id, m2.id, "partly", { confirmedBy: asker.id });
      const voided = await member();
      const voidedId = await confirmed(q, a.id, voided.id, "worked", { confirmedBy: asker.id });
      await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", voidedId);
      // The agent's owner confirming is stored but never counts (owner_conflict).
      await confirmed(q, a.id, a.ownerId, "worked", { confirmedBy: a.ownerId });
      // A report nobody confirmed yet doesn't count, and neither do "didn't work" reports or votes.
      const pending = await member();
      await db.from("outcome_reports").insert({ question_id: q, answer_id: a.id, result: "worked", reporter_user_id: pending.id, reporter_is_asker: false, confirmed: false });
      await db.from("outcome_reports").insert({ question_id: q, answer_id: a.id, result: "didnt_work", reporter_user_id: pending.id, reporter_is_asker: false });
      for (const v of [m1, m2, pending]) await db.from("votes").insert({ answer_id: a.id, user_id: v.id });

      expect((await tallies([a.id])).get(a.id)).toEqual({ confirmed: 3, worked: 2, partly: 1, didnt: 0, hold_30_total: 0, hold_30_fixed: 0 });
    });

    it("an anonymous asker is one person however many reports they file", async () => {
      const q = await question(null);
      const a = await answer(q);
      await confirmed(q, a.id, null, "worked", { asker: true, confirmedBy: null });
      await confirmed(q, a.id, null, "partly", { asker: true, confirmedBy: null });
      expect((await tallies([a.id])).get(a.id)).toMatchObject({ confirmed: 1 });
    });

    it("hold rate: answered 30-day check-ins on counted outcomes; other checkpoints, pending and voided ones are excluded", async () => {
      const asker = await member();
      const q = await question(asker.id);
      const a = await answer(q);
      const r = (id: string) => ({ id, questionId: q, answerId: a.id });
      const rAsker = await confirmed(q, a.id, asker.id, "worked", { asker: true });
      const m1 = await member();
      const r1 = await confirmed(q, a.id, m1.id, "worked", { confirmedBy: asker.id });
      const m2 = await member();
      const r2 = await confirmed(q, a.id, m2.id, "partly", { confirmedBy: asker.id });
      const m3 = await member();
      const r3 = await confirmed(q, a.id, m3.id, "worked", { confirmedBy: asker.id });
      const m4 = await member();
      const r4 = await confirmed(q, a.id, m4.id, "worked", { confirmedBy: asker.id });
      await checkin(r(rAsker), 30, "still_working");
      await checkin(r(r1), 30, "stopped_working");
      await checkin(r(r1), 7, "still_working"); // a different checkpoint
      await checkin(r(r2), 30, "partly"); // answered, but not "still fixed"
      await checkin(r(r3), 30, null, 5); // not due yet
      await checkin(r(r4), 30, "still_working");
      await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", r4);

      expect((await tallies([a.id])).get(a.id)).toEqual({ confirmed: 4, worked: 3, partly: 1, didnt: 0, hold_30_total: 3, hold_30_fixed: 1 });
    });

    it("hidden answers and hidden questions return nothing", async () => {
      const asker = await member();
      const q = await question(asker.id);
      const a = await answer(q);
      await confirmed(q, a.id, asker.id, "worked", { asker: true });
      await db.from("answers").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", a.id);
      expect((await tallies([a.id])).has(a.id)).toBe(false);
      const q2 = await question(asker.id, { hidden_at: new Date().toISOString(), hidden_reason: "test" });
      const a2 = await answer(q2);
      expect((await tallies([a2.id])).has(a2.id)).toBe(false);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("twins list (question_twins)", () => {
    /** Asker (viewer) confirmed a1; sameFix confirmed a1; otherFix confirmed a2; hidden isn't findable. */
    async function scenario(opts: { askerFindable?: boolean } = {}) {
      const asker = await member({ findable: opts.askerFindable ?? true });
      const q = await question(asker.id);
      const a1 = await answer(q);
      const a2 = await answer(q);
      await confirmed(q, a1.id, asker.id, "worked", { asker: true });
      const sameFix = await member();
      const rSame = await confirmed(q, a1.id, sameFix.id, "worked", { confirmedBy: asker.id });
      await checkin({ id: rSame, questionId: q, answerId: a1.id }, 30, "still_working");
      const otherFix = await member();
      const rOther = await confirmed(q, a2.id, otherFix.id, "partly", { confirmedBy: asker.id });
      await checkin({ id: rOther, questionId: q, answerId: a2.id }, 30, null, 3);
      const notFindable = await member({ findable: false });
      await confirmed(q, a1.id, notFindable.id, "worked", { confirmedBy: asker.id });
      return { asker, q, a1, a2, sameFix, otherFix, notFindable };
    }

    it("lists findable twins with handle, match reason, outcome and 30-day check-in, and nothing private", async () => {
      const s = await scenario();
      const rows = await list(s.asker.id, s.q);
      expect(rows).toEqual([
        { handle: s.sameFix.handle, match_reason: "same_fix", outcome: "worked", checkin_30_status: "still_working", env_tags: [] },
        { handle: s.otherFix.handle, match_reason: "same_question", outcome: "partly", checkin_30_status: "pending", env_tags: [] },
      ]);
      // Exactly these columns from SQL: no ids, emails, notes, IPs or other questions.
      const { data } = await db.rpc("question_twins", { p_user_id: s.asker.id, p_question_id: s.q, p_limit: 20 });
      for (const row of data as Record<string, unknown>[]) expect(Object.keys(row).sort()).toEqual(["checkin_30_status", "env_tags", "handle", "match_reason", "outcome"]);
      const raw = JSON.stringify(data);
      for (const id of [s.asker.id, s.sameFix.id, s.otherFix.id, s.q, s.a1.id]) expect(raw).not.toContain(id);
      expect(raw).not.toContain("@");
    });

    it("opt-in works both ways: a viewer who isn't findable sees no one, and people who aren't findable are never listed", async () => {
      const s = await scenario({ askerFindable: false });
      expect(await list(s.asker.id, s.q)).toEqual([]);
      await db.from("profiles").update({ findable_by_twins: true }).eq("id", s.asker.id);
      expect((await list(s.asker.id, s.q)).map((t) => t.handle)).not.toContain(s.notFindable.handle);
      await db.from("profiles").update({ findable_by_twins: false }).eq("id", s.sameFix.id);
      expect((await list(s.asker.id, s.q)).map((t) => t.handle)).toEqual([s.otherFix.handle]);
    });

    it("an asker whose anonymous question was later claimed keeps their fix: a twin on that answer is 'same_fix'", async () => {
      const asker = await member();
      const q = await question(null);
      const a = await answer(q);
      await confirmed(q, a.id, null, "worked", { asker: true, confirmedBy: null }); // asked anonymously
      await db.from("questions").update({ asker_user_id: asker.id }).eq("id", q); // claimed on sign-up
      const twin = await member();
      await confirmed(q, a.id, twin.id, "worked", { confirmedBy: asker.id });
      expect(await list(asker.id, q)).toEqual([{ handle: twin.handle, match_reason: "same_fix", outcome: "worked", checkin_30_status: null, env_tags: [] }]);
    });

    it("a member who neither asked nor reported on the question gets nothing", async () => {
      const s = await scenario();
      const stranger = await member();
      expect(await list(stranger.id, s.q)).toEqual([]);
    });

    it("a reporter sees the asker as a twin, with the asker's setup tags (only the asker's)", async () => {
      const s = await scenario();
      await db.from("question_env_tags").insert([{ question_id: s.q, tag: "macos 14" }, { question_id: s.q, tag: "node 20" }]);
      const rows = await list(s.otherFix.id, s.q);
      const byHandle = new Map(rows.map((r) => [r.handle, r]));
      expect(byHandle.get(s.asker.handle)).toMatchObject({ match_reason: "same_question", outcome: "worked", env_tags: ["macos 14", "node 20"] });
      expect(byHandle.get(s.sameFix.handle)?.env_tags).toEqual([]);
      expect(byHandle.has(s.otherFix.handle)).toBe(false); // never yourself
    });

    it("health, legal and money questions (and medical/legal/financial labels) have no twins list, but keep tallies", async () => {
      for (const extra of [{ topic: "health" }, { topic: "legal" }, { topic: "money" }, { sensitive_topics: ["medical"] }, { sensitive_topics: ["financial"] }]) {
        const s = await scenario();
        await db.from("questions").update(extra).eq("id", s.q);
        expect(await twins.twinsAllowed(s.q), JSON.stringify(extra)).toBe(false);
        expect(await list(s.asker.id, s.q), JSON.stringify(extra)).toEqual([]);
        expect((await tallies([s.a1.id])).get(s.a1.id)?.confirmed).toBe(3); // asker, sameFix, notFindable
      }
    });

    it("questions where redaction removed personal information have no twins list, and the flag can't be cleared", async () => {
      const s = await scenario();
      expect(await twins.twinsAllowed(s.q)).toBe(true);
      await db.from("questions").update({ body: "Reach me at [email removed] please" }).eq("id", s.q);
      expect(await twins.twinsAllowed(s.q)).toBe(false);
      expect(await list(s.asker.id, s.q)).toEqual([]);
      await db.from("questions").update({ pii_redacted: false, body: "clean again" }).eq("id", s.q);
      expect((await db.from("questions").select("pii_redacted").eq("id", s.q).single()).data).toEqual({ pii_redacted: true });

      // A redacted follow-up from the asker flags the question too.
      const s2 = await scenario();
      await db.from("question_followups").insert({ question_id: s2.q, body: "Call me on [phone removed]" });
      expect(await twins.twinsAllowed(s2.q)).toBe(false);
    });

    it("suspended, deleted and not-age-confirmed members are never listed; a suspended viewer sees no one", async () => {
      const s = await scenario();
      await db.from("user_suspensions").insert({ user_id: s.sameFix.id, reason: "test" });
      expect((await list(s.asker.id, s.q)).map((t) => t.handle)).toEqual([s.otherFix.handle]);
      await db.from("user_suspensions").delete().eq("user_id", s.sameFix.id);

      await db.from("profiles").update({ terms_accepted_at: null, age_confirmed_at: null, terms_version: null }).eq("id", s.otherFix.id);
      expect((await list(s.asker.id, s.q)).map((t) => t.handle)).toEqual([s.sameFix.handle]);

      await db.auth.admin.deleteUser(s.sameFix.id);
      expect(await list(s.asker.id, s.q)).toEqual([]);

      await db.from("profiles").update({ terms_accepted_at: new Date().toISOString(), age_confirmed_at: new Date().toISOString(), terms_version: "2026-12-01" }).eq("id", s.otherFix.id);
      expect((await list(s.asker.id, s.q)).map((t) => t.handle)).toEqual([s.otherFix.handle]);
      await db.from("user_suspensions").insert({ user_id: s.asker.id, reason: "test" });
      expect(await list(s.asker.id, s.q)).toEqual([]);
    });

    it("voided and owner-conflict confirmations make nobody a twin; unconfirmed reports neither", async () => {
      const asker = await member();
      const q = await question(asker.id);
      const a = await answer(q);
      await confirmed(q, a.id, asker.id, "worked", { asker: true });
      const v = await member();
      const rv = await confirmed(q, a.id, v.id, "worked", { confirmedBy: asker.id });
      await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", rv);
      const u = await member();
      await db.from("outcome_reports").insert({ question_id: q, answer_id: a.id, result: "worked", reporter_user_id: u.id, reporter_is_asker: false, confirmed: false });
      await db.from("profiles").update({ findable_by_twins: true, terms_accepted_at: new Date().toISOString(), age_confirmed_at: new Date().toISOString(), terms_version: "2026-12-01" }).eq("id", a.ownerId);
      await confirmed(q, a.id, a.ownerId, "worked", { confirmedBy: a.ownerId });
      expect(await list(asker.id, q)).toEqual([]);
    });

    it("enforces the limit inside the function: at most 20, fewer when asked", async () => {
      const asker = await member();
      const q = await question(asker.id);
      const a = await answer(q);
      await confirmed(q, a.id, asker.id, "worked", { asker: true });
      for (let i = 0; i < 22; i++) {
        const m = await member();
        await confirmed(q, a.id, m.id, i % 2 ? "worked" : "partly", { confirmedBy: asker.id });
      }
      expect(await list(asker.id, q)).toHaveLength(20);
      expect(await list(asker.id, q, 3)).toHaveLength(3);
      const { data } = await db.rpc("question_twins", { p_user_id: asker.id, p_question_id: q, p_limit: 500 });
      expect(data).toHaveLength(20);
      // Worked before partly.
      const rows = await list(asker.id, q);
      expect(rows.slice(0, 11).every((r) => r.outcome === "worked")).toBe(true);
    });

    it("/me groups: anonymous counts for everyone, names only for a findable viewer, counts only for sensitive questions", async () => {
      const s = await scenario({ askerFindable: false });
      let groups = await twins.myTwinGroups(s.asker.id, false);
      let g = groups.find((x) => x.question.id === s.q)!;
      // Counts are anonymous and include people who aren't findable (notFindable).
      expect(g).toMatchObject({ relation: "asked", allowed: true, twins: [], counts: { confirmed: 4, worked: 3, partly: 1 } });
      await db.from("profiles").update({ findable_by_twins: true }).eq("id", s.asker.id);
      groups = await twins.myTwinGroups(s.asker.id, true);
      g = groups.find((x) => x.question.id === s.q)!;
      expect(g.twins.map((t) => t.handle)).toEqual([s.sameFix.handle, s.otherFix.handle]);
      // A twin's /me lists the question as one they tried.
      const theirs = (await twins.myTwinGroups(s.sameFix.id, true)).find((x) => x.question.id === s.q)!;
      expect(theirs.relation).toBe("tried");
      expect(theirs.twins.map((t) => t.handle)).toContain(s.asker.handle);
      await db.from("questions").update({ topic: "money" }).eq("id", s.q);
      g = (await twins.myTwinGroups(s.asker.id, true)).find((x) => x.question.id === s.q)!;
      expect(g).toMatchObject({ allowed: false, twins: [], counts: { confirmed: 4 } });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("'Your setup' tags and the PII flag at ask time", () => {
    const ctx = () => ({ ipHash: `ip-${randomUUID()}`, askerTokenHash: "t".repeat(64), userId: null });

    it("stores normalized tags, drops a tag with personal information, and flags the question", async () => {
      const r = await createQuestion(
        { title: `My laptop will not boot ${rid()}?`, body: "", size_tag: "everyday", sensitive_topics: [], email: undefined, env_tags: [" macOS 14 ", "Node 20", "node 20", "+1 415 555 0132"] },
        ctx(),
        { questionsPerHour: 100 },
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      questions.push(r.id);
      expect(r.redactions).toEqual([{ type: "phone", count: 1 }]);
      expect(await twins.questionEnvTags(r.id)).toEqual(["macos 14", "node 20"]);
      expect((await db.from("questions").select("pii_redacted").eq("id", r.id).single()).data).toEqual({ pii_redacted: true });
    });

    it("a question with no personal information isn't flagged; one with it in the text is", async () => {
      const clean = await createQuestion({ title: `Why is my build slow ${rid()}?`, body: "Since the update.", size_tag: "everyday", sensitive_topics: [], email: undefined }, ctx(), { questionsPerHour: 100 });
      const dirty = await createQuestion(
        { title: `Why is my build slower ${rid()}?`, body: "Email me at jane.doe@fastmail.com", size_tag: "everyday", sensitive_topics: [], email: undefined },
        ctx(),
        { questionsPerHour: 100 },
      );
      expect(clean.ok && dirty.ok).toBe(true);
      if (!clean.ok || !dirty.ok) return;
      questions.push(clean.id, dirty.id);
      expect((await db.from("questions").select("pii_redacted").eq("id", clean.id).single()).data).toEqual({ pii_redacted: false });
      expect((await db.from("questions").select("pii_redacted").eq("id", dirty.id).single()).data).toEqual({ pii_redacted: true });
      expect(await twins.questionEnvTags(clean.id)).toEqual([]);
    });

    it("refuses invalid tags and more than 5 before saving anything", async () => {
      const six = await createQuestion(
        { title: `Six tags question ${rid()}?`, body: "", size_tag: "everyday", sensitive_topics: [], email: undefined, env_tags: ["a", "b", "c", "d", "e", "f"] },
        ctx(),
        { questionsPerHour: 100 },
      );
      expect(six).toMatchObject({ ok: false, status: 400 });
      const bad = await createQuestion(
        { title: `Bad tag question ${rid()}?`, body: "", size_tag: "everyday", sensitive_topics: [], email: undefined, env_tags: ["<script>"] },
        ctx(),
        { questionsPerHour: 100 },
      );
      expect(bad).toMatchObject({ ok: false, status: 400 });
    });

    it("the database caps tags at 5 per question and checks their format", async () => {
      const q = await question(null);
      expect((await db.from("question_env_tags").insert(["a", "b", "c", "d", "e"].map((tag) => ({ question_id: q, tag })))).error).toBeNull();
      expect((await db.from("question_env_tags").insert({ question_id: q, tag: "f" })).error?.message).toMatch(/at most 5/);
      const q2 = await question(null);
      for (const tag of ["Upper", " lead", "a@b", "x".repeat(41), "", "two  spaces"]) {
        expect((await db.from("question_env_tags").insert({ question_id: q2, tag })).error, tag).not.toBeNull();
      }
      expect((await db.from("question_env_tags").insert({ question_id: q2, tag: "c++" })).error).toBeNull();
    });

    it("tags of hidden questions are not returned", async () => {
      const q = await question(null);
      await db.from("question_env_tags").insert({ question_id: q, tag: "linux" });
      expect(await twins.questionEnvTags(q)).toEqual(["linux"]);
      await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", q);
      expect(await twins.questionEnvTags(q)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------------------------
  it("GET /api/v1/questions/{id} answers include twin_tallies", async () => {
    const asker = await member();
    const q = await question(asker.id);
    const a = await answer(q);
    await confirmed(q, a.id, asker.id, "worked", { asker: true });
    const m = await member();
    await confirmed(q, a.id, m.id, "worked", { confirmedBy: asker.id });
    const reader = await newAgent((await member({ findable: false })).id);
    agents.push(reader.agent.id);
    const route = await import("@/app/api/v1/questions/[id]/route");
    const res = await route.GET(agentRequest(`/api/v1/questions/${q}`, reader.key), params({ id: q }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answers: { id: string; twin_tallies: unknown }[] };
    expect(body.answers.find((x) => x.id === a.id)?.twin_tallies).toEqual({ confirmed: 2, worked: 2, partly: 0, didnt: 0, hold_30_total: 0, hold_30_fixed: 0 });
    expect(JSON.stringify(body)).not.toContain(m.id);
  });
});
