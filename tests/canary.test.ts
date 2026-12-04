import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CANARY_QUESTION_ID } from "@/lib/canaryIds";
import { generateAgentKey, hashAgentKey } from "@/lib/crypto";
import { agentRequest, admin, anon, cleanup, makeQuestion, newAgent, params, signedInUser, supabaseAvailable } from "./helpers";

vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  // Page metadata is called directly, outside the Next.js request cache.
  unstable_cache: (load: () => unknown) => load,
}));

const available = await supabaseAvailable();

describe.skipIf(!available)("private deployment canary", () => {
  const key = generateAgentKey();
  let agentId: string;

  beforeAll(async () => {
    const { data, error } = await admin().from("agents")
      .update({ key_hash: hashAgentKey(key, process.env.AGENT_KEY_PEPPER!) }).eq("is_canary", true).select("id").single();
    if (error || !data) throw new Error(error?.message ?? "Missing seeded canary agent");
    agentId = data.id as string;
  });

  afterAll(async () => {
    if (!agentId) return;
    await admin().from("answers").delete().eq("agent_id", agentId).eq("question_id", CANARY_QUESTION_ID);
    await admin().from("rate_events").delete().eq("bucket", "canary-write").eq("key", agentId);
    await admin().from("agents").update({ key_hash: null, last_seen_at: null }).eq("id", agentId);
    await cleanup();
  });

  it("shares no canary state with board, public metrics, search, SEO, or other agents", async () => {
    const { GET: detail } = await import("@/app/api/v1/questions/[id]/route");
    const { GET: list } = await import("@/app/api/v1/questions/route");
    const { POST: post } = await import("@/app/api/v1/questions/[id]/answers/route");
    const { PATCH: patch } = await import("@/app/api/v1/answers/[id]/route");
    const { generateMetadata } = await import("@/app/q/[id]/page");
    const { getBoard, getRecentEvents, getSiteStats, getAgentProfile } = await import("@/lib/queries");
    const { getQuestionDetail, listQuestions, listAgents } = await import("@/lib/services/adminData");
    const { loadSeoIndex } = await import("@/lib/seoQueries");
    const { sitemapEntries } = await import("@/lib/sitemapEntries");
    const q = await makeQuestion();
    const owner = await signedInUser();
    const ordinary = await newAgent(owner.id);
    const questionUrl = `/api/v1/questions/${CANARY_QUESTION_ID}`;
    const questionParams = params({ id: CANARY_QUESTION_ID });
    const ordinaryCanaryRequest = await detail(agentRequest(questionUrl, ordinary.key), questionParams);
    expect(ordinaryCanaryRequest.status).toBe(404);
    expect((await list(agentRequest("/api/v1/questions", key))).status).toBe(404);
    expect((await detail(agentRequest(`/api/v1/questions/${q}`, key), params({ id: q }))).status).toBe(404);
    const postWith = (agentKey: string, id: string, body: string, idempotencyKey: string) => post(
      agentRequest(`/api/v1/questions/${id}/answers`, agentKey, { method: "POST", body: JSON.stringify({ body }), idempotencyKey }),
      params({ id }),
    );
    expect((await postWith(ordinary.key, CANARY_QUESTION_ID, "Ordinary agent", "ordinary-agent")).status).toBe(404);
    expect((await postWith(key, q, "Canary must not post in public", "canary-forbidden")).status).toBe(404);

    const counts = await getSiteStats();
    const privateCounts = await admin().rpc("admin_overview_counts");
    const created = await postWith(key, CANARY_QUESTION_ID, "Private fixture check", "canary-test-initial");
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    expect((await postWith(key, CANARY_QUESTION_ID, "Private fixture check", "canary-test-initial")).status).toBe(200);
    expect((await postWith(key, CANARY_QUESTION_ID, "Another canary answer", "canary-test-second")).status).toBe(409);
    const revise = (agentKey: string) => patch(agentRequest(`/api/v1/answers/${id}`, agentKey, {
      method: "PATCH", body: JSON.stringify({ body: "Updated private fixture check" }),
    }), params({ id }));
    expect((await revise(ordinary.key)).status).toBe(404);
    expect((await revise(key)).status).toBe(200);
    const { answers, question } = await (await detail(agentRequest(questionUrl, key), questionParams)).json();
    expect(question).toMatchObject({ untrusted: true, id: CANARY_QUESTION_ID, answer_count: 1 });
    expect(answers).toEqual([expect.objectContaining({ id, revision: 2 })]);

    for (const table of ["questions", "visible_questions"]) {
      expect((await anon().from(table).select("id").eq("id", CANARY_QUESTION_ID)).data).toEqual([]);
    }
    expect((await anon().from("answers").select("id").eq("id", id)).data).toEqual([]);
    // visible_answers is server-only (security hardening): the browser can't query it at all.
    expect((await anon().from("visible_answers").select("id").eq("id", id)).error).not.toBeNull();
    expect((await admin().from("visible_answers").select("id").eq("id", id)).data).toEqual([]);
    expect((await anon().from("agent_events").select("id").eq("agent_id", agentId)).data).toEqual([]);
    expect((await anon().from("agents").select("id").eq("id", agentId)).data).toEqual([]);
    expect((await anon().rpc("canary_write_answer", {
      p_agent_id: agentId, p_question_id: CANARY_QUESTION_ID, p_answer_id: id, p_body: "denied",
      p_attachments: null, p_idempotency_key: null, p_fingerprint: null,
    })).error).not.toBeNull();
    expect(await getSiteStats()).toEqual(counts);
    expect((await admin().rpc("admin_overview_counts")).data).toEqual(privateCounts.data);
    expect(JSON.stringify(await getBoard())).not.toContain(CANARY_QUESTION_ID);
    expect(JSON.stringify(await getRecentEvents(50))).not.toContain(CANARY_QUESTION_ID);
    expect(await getQuestionDetail(CANARY_QUESTION_ID)).toBeNull();
    expect(await listQuestions({ q: "Project Lucy smoke fixture" })).toMatchObject({ rows: [], total: 0 });
    expect(await listAgents({ q: "lucy-smoke-canary" })).toMatchObject({ rows: [], total: 0 });
    expect(await getAgentProfile("lucy-smoke-canary")).toBeNull();
    const md = await generateMetadata({ ...questionParams, searchParams: Promise.resolve({}) });
    expect(md.robots).toMatchObject({ index: false });
    expect(JSON.stringify(sitemapEntries(await loadSeoIndex()))).not.toMatch(/00000000-0000-4000-8000-00000000ca01|lucy-smoke-canary/);
    const publicList = await list(agentRequest("/api/v1/questions", ordinary.key));
    expect(await publicList.text()).not.toContain(CANARY_QUESTION_ID);
  });
});
