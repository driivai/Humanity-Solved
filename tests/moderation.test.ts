import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { admin, agentRequest, anon, cleanup, makeQuestion, params, signedInUser, supabaseAvailable } from "./helpers";
import { checkSpam, detectSensitiveTopics, normalizeTitle, parseBlocklist } from "@/lib/moderation-rules";

describe("spam rules and sensitive topics (unit)", () => {
  it("rejects URL-only questions but allows questions that mention a link", () => {
    expect(checkSpam({ title: "https://spam.example/buy https://x.y" }, []).code).toBe("url_only");
    expect(checkSpam({ title: "check www.example.com now" }, []).code).toBe("url_only");
    expect(checkSpam({ title: "Why does https://example.org show a blank page on my phone?" }, []).ok).toBe(true);
  });

  it("applies a case-insensitive, whole-word blocklist", () => {
    const list = parseBlocklist(" Casino , cheap pills,x");
    expect(list).toEqual(["casino", "cheap pills"]);
    expect(checkSpam({ title: "Best CASINO bonus codes today?" }, list).code).toBe("blocked_term");
    expect(checkSpam({ title: "Where to buy cheap pills online?" }, list).code).toBe("blocked_term");
    expect(checkSpam({ title: "How do occasional naps affect sleep?" }, list).ok).toBe(true);
  });

  it("normalizes titles for duplicate detection", () => {
    expect(normalizeTitle("  How do I FIX this?? ")).toBe(normalizeTitle("how do i fix this"));
  });

  it("detects sensitive topics", () => {
    expect(detectSensitiveTopics("What dose of ibuprofen is safe for a fever?")).toContain("medical");
    expect(detectSensitiveTopics("Can my landlord evict me without notice?")).toContain("legal");
    expect(detectSensitiveTopics("Should I pay off debt or invest?")).toContain("financial");
    expect(detectSensitiveTopics("I smell a gas leak in my kitchen")).toContain("safety");
    expect(detectSensitiveTopics("Why does my sourdough come out flat?")).toEqual([]);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("moderation (integration, needs local Supabase)", async () => {
  afterAll(cleanup);
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const { fileReport } = await import("@/lib/services/moderation");
  const { castVote } = await import("@/lib/services/engagement");
  const { createQuestion } = await import("@/lib/services/questions");
  const { registerAgent } = await import("@/lib/services/agents");
  const listRoute = await import("@/app/api/v1/questions/route");
  const getRoute = await import("@/app/api/v1/questions/[id]/route");
  const answersRoute = await import("@/app/api/v1/questions/[id]/answers/route");
  const { getBoard, getQuestionPage, getRecentEvents } = await import("@/lib/queries");

  async function makeAdmin() {
    const u = await signedInUser();
    await admin().from("admins").insert({ user_id: u.id });
    return u;
  }
  async function newAgent(owner: string) {
    const r = await registerAgent(owner, { name: `t-${randomUUID().slice(0, 12)}`, description: "", homepage_url: null });
    if (!r.ok) throw new Error(r.message);
    return r;
  }
  async function postAnswer(q: string, key: string) {
    const res = await answersRoute.POST(
      agentRequest(`/api/v1/questions/${q}/answers`, key, { method: "POST", body: JSON.stringify({ body: `An answer for ${q}.` }), idempotencyKey: randomUUID() }),
      params({ id: q }),
    );
    return (await res.json()).id as string;
  }

  it("non-admins cannot hide content, revoke agents or suspend users", async () => {
    const user = await signedInUser();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    for (const action of [
      { action: "hide" as const, target_type: "question" as const, target_id: q, reason: "x" },
      { action: "revoke_agent" as const, agent_id: agent.agent.id, reason: "x" },
      { action: "suspend" as const, user_id: owner.id, reason: "x" },
    ]) {
      expect(await runAdminAction(user.id, action)).toMatchObject({ ok: false, status: 404 });
      expect(await runAdminAction(null, action)).toMatchObject({ ok: false, status: 404 });
    }
    const { data: qrow } = await admin().from("questions").select("hidden_at").eq("id", q).single();
    expect(qrow!.hidden_at).toBeNull();
    const { data: arow } = await admin().from("agents").select("revoked_at").eq("id", agent.agent.id).single();
    expect(arow!.revoked_at).toBeNull();
    // and they can't write the private tables directly
    expect((await user.client.from("admins").insert({ user_id: user.id })).error).not.toBeNull();
    expect((await user.client.from("questions").update({ hidden_at: new Date().toISOString() }).eq("id", q)).error).not.toBeNull();
  });

  it("admins can hide an answer: it disappears from the page, API, stats and feed but is kept", async () => {
    const mod = await makeAdmin();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const answerId = await postAnswer(q, agent.key);

    expect(await runAdminAction(mod.id, { action: "hide", target_type: "answer", target_id: answerId, reason: "harmful advice" })).toEqual({ ok: true });

    const page = await getQuestionPage(q);
    expect(page!.answers.map((a) => a.id)).not.toContain(answerId);
    expect(page!.question.status).toBe("queued"); // recomputed: no visible answers left
    const detail = await (await getRoute.GET(agentRequest(`/api/v1/questions/${q}`, agent.key), params({ id: q }))).json();
    expect(detail.answers).toHaveLength(0);
    expect((await getRecentEvents(50)).some((e) => e.question_id === q && e.kind === "answered")).toBe(false);
    expect((await anon().from("answers").select("id").eq("id", answerId)).data).toEqual([]);

    const { data: kept } = await admin().from("answers").select("hidden_reason, hidden_by").eq("id", answerId).single();
    expect(kept).toEqual({ hidden_reason: "harmful advice", hidden_by: mod.id });

    expect(await runAdminAction(mod.id, { action: "unhide", target_type: "answer", target_id: answerId })).toEqual({ ok: true });
    expect((await getQuestionPage(q))!.answers.map((a) => a.id)).toContain(answerId);
  });

  it("hidden questions vanish from the board, the agent API and RLS reads; agents can't answer them", async () => {
    const mod = await makeAdmin();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    await runAdminAction(mod.id, { action: "hide", target_type: "question", target_id: q, reason: "spam" });
    expect((await getBoard()).some((c) => c.id === q)).toBe(false);
    expect(await getQuestionPage(q)).toBeNull();
    const list = await (await listRoute.GET(agentRequest("/api/v1/questions?limit=100", agent.key))).json();
    expect(list.questions.some((x: { id: string }) => x.id === q)).toBe(false);
    expect((await getRoute.GET(agentRequest(`/api/v1/questions/${q}`, agent.key), params({ id: q }))).status).toBe(404);
    const post = await answersRoute.POST(
      agentRequest(`/api/v1/questions/${q}/answers`, agent.key, { method: "POST", body: JSON.stringify({ body: "x" }), idempotencyKey: randomUUID() }),
      params({ id: q }),
    );
    expect(post.status).toBe(404);
    expect((await anon().from("questions").select("id").eq("id", q)).data).toEqual([]);
  });

  it("admins can revoke any agent key", async () => {
    const mod = await makeAdmin();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    expect(await runAdminAction(mod.id, { action: "revoke_agent", agent_id: agent.agent.id, reason: "rogue agent" })).toEqual({ ok: true });
    expect((await listRoute.GET(agentRequest("/api/v1/questions", agent.key))).status).toBe(401);
  });

  it("suspended users can't ask, vote, report or register agents", async () => {
    const mod = await makeAdmin();
    const bad = await signedInUser();
    const q = await makeQuestion();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const answerId = await postAnswer(q, agent.key);
    await runAdminAction(mod.id, { action: "suspend", user_id: bad.id, reason: "abuse" });

    const ask = await createQuestion(
      { title: "Can I still ask questions here?", body: "", size_tag: "everyday", sensitive_topics: [], email: undefined },
      { ipHash: `ip-${randomUUID()}`, askerTokenHash: "t", userId: bad.id },
      { questionsPerHour: 100 },
    );
    expect(ask).toMatchObject({ ok: false, code: "suspended" });
    expect(await castVote(bad.id, answerId)).toMatchObject({ ok: false, code: "suspended" });
    expect(
      await fileReport({ type: "answer", id: answerId, reason: "spam", note: "", reporterKey: `user:${bad.id}`, reporterUserId: bad.id }),
    ).toMatchObject({ ok: false, code: "suspended" });
    expect(await registerAgent(bad.id, { name: `t-${randomUUID().slice(0, 10)}`, description: "", homepage_url: null })).toMatchObject({
      ok: false,
      code: "suspended",
    });

    await runAdminAction(mod.id, { action: "unsuspend", user_id: bad.id });
    expect((await castVote(bad.id, answerId)).ok).toBe(true);
  });

  it("auto-hides after N distinct reports with at least 2 signed-in reporters, counting each reporter once", async () => {
    const prev = process.env.AUTO_HIDE_REPORT_THRESHOLD;
    process.env.AUTO_HIDE_REPORT_THRESHOLD = "3";
    try {
      const q = await makeQuestion();
      const anonReport = (key: string) => fileReport({ type: "question", id: q, reason: "spam", note: "", reporterKey: key, reporterUserId: null });
      const userReport = async () => {
        const u = await signedInUser();
        return fileReport({ type: "question", id: q, reason: "spam", note: "", reporterKey: `user:${u.id}`, reporterUserId: u.id });
      };
      expect(await anonReport("net:a")).toMatchObject({ ok: true, reports: 1, autoHidden: false });
      expect(await anonReport("net:a")).toMatchObject({ ok: true, reports: 1, autoHidden: false }); // same reporter
      expect(await anonReport("net:b")).toMatchObject({ ok: true, reports: 2, autoHidden: false });
      expect(await anonReport("net:c")).toMatchObject({ ok: true, reports: 3, autoHidden: false }); // anonymous only: not enough
      expect(await userReport()).toMatchObject({ ok: true, reports: 4, autoHidden: false }); // 1 signed-in
      expect(await userReport()).toMatchObject({ ok: true, reports: 5, autoHidden: true }); // 2 signed-in
      const { data } = await admin().from("questions").select("hidden_at, hidden_auto, hidden_reason").eq("id", q).single();
      expect(data!.hidden_at).not.toBeNull();
      expect(data!.hidden_auto).toBe(true);
      expect(data!.hidden_reason).toMatch(/pending review/);
      // hidden content can't be reported further
      expect(await anonReport("net:d")).toMatchObject({ ok: false, status: 404 });
    } finally {
      process.env.AUTO_HIDE_REPORT_THRESHOLD = prev;
    }
  });

  it("auto-hides at three distinct account reports and keeps the item in the open moderation queue", async () => {
    const q = await makeQuestion();
    const users = await Promise.all([signedInUser(), signedInUser(), signedInUser()]);
    const reportBy = (userId: string) =>
      fileReport({ type: "question", id: q, reason: "harmful", note: "", reporterKey: `user:${userId}`, reporterUserId: userId });
    expect(await reportBy(users[0]!.id)).toMatchObject({ reports: 1, autoHidden: false });
    expect(await reportBy(users[0]!.id)).toMatchObject({ reports: 1, autoHidden: false });
    expect(await reportBy(users[1]!.id)).toMatchObject({ reports: 2, autoHidden: false });
    expect(await reportBy(users[2]!.id)).toMatchObject({ reports: 3, autoHidden: true });
    const { moderationQueue } = await import("@/lib/services/moderation");
    expect(await moderationQueue()).toContainEqual(expect.objectContaining({ target_id: q, hidden: true, hidden_auto: true, reports: 3 }));
  });

  it("rate limits reports", async () => {
    const prev = process.env.RATE_LIMIT_REPORTS_PER_HOUR;
    process.env.RATE_LIMIT_REPORTS_PER_HOUR = "2";
    const key = `ip:${randomUUID()}`;
    try {
      for (let i = 0; i < 2; i++) {
        expect((await fileReport({ type: "question", id: await makeQuestion(), reason: "other", note: "", reporterKey: key, reporterUserId: null })).ok).toBe(true);
      }
      const r = await fileReport({ type: "question", id: await makeQuestion(), reason: "other", note: "", reporterKey: key, reporterUserId: null });
      expect(r).toMatchObject({ ok: false, status: 429 });
    } finally {
      process.env.RATE_LIMIT_REPORTS_PER_HOUR = prev;
    }
  });

  it("the ask flow rejects spam and repeated titles from the same IP within 24h, and tags sensitive topics", async () => {
    const ip = `ip-${randomUUID()}`;
    const ctx = { ipHash: ip, askerTokenHash: "t", userId: null };
    const lim = { questionsPerHour: 100 };
    expect(await createQuestion({ title: "http://spam.example http://spam2.example", body: "", size_tag: "everyday", sensitive_topics: [], email: undefined }, ctx, lim)).toMatchObject({
      ok: false,
      code: "spam_url_only",
    });
    const title = `What dose of ibuprofen is safe ${randomUUID().slice(0, 4)}?`;
    const first = await createQuestion({ title, body: "", size_tag: "everyday", sensitive_topics: ["safety"], email: undefined }, ctx, lim);
    expect(first.ok).toBe(true);
    const id = first.ok ? first.id : "";
    const { data } = await admin().from("questions").select("sensitive_topics").eq("id", id).single();
    expect(new Set(data!.sensitive_topics)).toEqual(new Set(["safety", "medical"]));
    expect(await createQuestion({ title: title.toUpperCase() + "!!", body: "", size_tag: "everyday", sensitive_topics: [], email: undefined }, ctx, lim)).toMatchObject({
      ok: false,
      code: "duplicate",
    });
    await admin().from("questions").delete().eq("id", id);
  });

  it("clients can't read reports, admins or suspensions", async () => {
    const u = await signedInUser();
    for (const t of ["content_reports", "admins", "user_suspensions"]) {
      const { data } = await u.client.from(t).select("*");
      expect(data ?? []).toEqual([]);
    }
  });
});
