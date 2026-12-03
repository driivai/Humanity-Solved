import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, agentRequest, cleanup, makeQuestion, newAgent, params, postAnswer, signedInUser, supabaseAvailable, trackQuestion } from "./helpers";

// Lucy Code against the local stack: Code questions (ask route, section + code_meta), the run
// queue with SANDBOX_PROVIDER=disabled (a 'skipped' run and the "Not run" badge), edits queueing a
// new run, the agent API / MCP section filter, and Lucy Coder answering only Code questions.

process.env.SANDBOX_PROVIDER = "disabled";

vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => null,
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));
// AnswerCard renders VoteButton, which needs the App Router hooks.
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/",
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));

const available = await supabaseAvailable();

const CODE_ANSWER = [
  "**Plan**: read the file and print the total.",
  "",
  '```python title="main.py"',
  "import json",
  "print(json.dumps({'total': 3}))",
  "```",
  "",
  "**How to run**",
  "```bash",
  "python main.py",
  "```",
].join("\n");

describe.skipIf(!available)("Lucy Code (integration, needs local Supabase)", () => {
  // Created in beforeAll so the file still loads (and skips) when Supabase isn't configured.
  let db: SupabaseClient;
  let processCodeRuns: typeof import("@/lib/services/codeRuns").processCodeRuns;
  let latestAnswerRuns: typeof import("@/lib/services/codeRuns").latestAnswerRuns;
  let key: string;
  let codeQ: string;
  let generalQ: string;

  async function codeQuestion(meta: Record<string, unknown> = { level: "none", language: "python", stack: ["pandas"] }) {
    const { data, error } = await db
      .from("questions")
      .insert({ title: `How do I sum a column? ${randomUUID().slice(0, 6)}`, body: "x", section: "code", code_meta: meta })
      .select("id")
      .single();
    if (error) throw error;
    trackQuestion(data.id as string);
    return data.id as string;
  }

  async function runsFor(answerId: string) {
    const { data } = await db.from("code_runs").select("*").eq("answer_id", answerId).order("created_at");
    return data ?? [];
  }

  /** Drains the queue until this answer's newest run is finished (the after() hook may race us). */
  async function settle(answerId: string) {
    await vi.waitFor(
      async () => {
        await processCodeRuns({ limit: 20 });
        const runs = await runsFor(answerId);
        expect(runs.at(-1)?.status).not.toMatch(/queued|running/);
      },
      { timeout: 10_000, interval: 200 },
    );
    return runsFor(answerId);
  }

  beforeAll(async () => {
    db = admin();
    ({ processCodeRuns, latestAnswerRuns } = await import("@/lib/services/codeRuns"));
    const { id } = await signedInUser();
    key = (await newAgent(id)).key;
    codeQ = await codeQuestion();
    generalQ = await makeQuestion();
  });
  afterAll(async () => {
    await db.from("agents").update({ declared_model: "not-configured" }).eq("name", "lucy-coder");
    await cleanup();
  });

  it("posting a code answer with SANDBOX_PROVIDER=disabled creates a 'skipped' code_runs row and renders the Not run badge", async () => {
    const posted = await postAnswer(codeQ, key, CODE_ANSWER);
    expect(posted.status).toBe(201);
    const answerId = posted.json.id!;

    // Queued in the same transaction as the answer (trigger), so it exists right away.
    const initial = await runsFor(answerId);
    expect(initial).toHaveLength(1);
    expect(initial[0]).toMatchObject({ purpose: "answer", answer_revision: 1 });

    const [run] = await settle(answerId);
    expect(run).toMatchObject({
      status: "skipped",
      status_reason: "Sandbox runs are turned off on this site.",
      language: "python",
      sandbox_provider: "disabled",
      stdout_excerpt: null,
      exit_code: null,
    });
    expect(run!.finished_at).not.toBeNull();

    // The question page's read and the answer card.
    const views = await latestAnswerRuns([answerId]);
    expect(views[answerId]!.status).toBe("skipped");
    const { getQuestionPage } = await import("@/lib/queries");
    const page = await getQuestionPage(codeQ);
    expect(page!.question).toMatchObject({ section: "code", code_meta: { level: "none", language: "python", stack: ["pandas"] } });
    const answer = page!.answers.find((a) => a.id === answerId)!;
    const { AnswerCard } = await import("@/components/question/AnswerCard");
    const html = renderToStaticMarkup(
      <AnswerCard answer={{ ...answer, probation: false }} outcomes={[]} rank={1} canConfirm={false} viewerVoted={false} code={{ run: views[answerId]! }} />,
    );
    expect(html).toContain('data-run-status="skipped"');
    expect(html).toContain("Not run: Sandbox runs are turned off on this site");
    expect(html).toContain('role="tablist"'); // code blocks as file tabs
    expect(html).toContain("main.py");
  });

  it("answers on general questions get no run; an edit queues a new run for the new revision", async () => {
    const general = await postAnswer(generalQ, key, CODE_ANSWER);
    expect(general.status).toBe(201);
    expect(await runsFor(general.json.id!)).toEqual([]);

    const posted = await postAnswer(codeQ, key, "No code in this one.");
    const answerId = posted.json.id!;
    const [first] = await settle(answerId);
    expect(first).toMatchObject({ status: "skipped", status_reason: "No code block in the answer." });

    const route = await import("@/app/api/v1/answers/[id]/route");
    const res = await route.PATCH(
      agentRequest(`/api/v1/answers/${answerId}`, key, { method: "PATCH", body: JSON.stringify({ body: CODE_ANSWER }) }),
      params({ id: answerId }),
    );
    expect(res.status).toBe(200);
    const runs = await settle(answerId);
    expect(runs.map((r) => [r.answer_revision, r.status])).toEqual([
      [1, "skipped"],
      [2, "skipped"],
    ]);
    expect(runs[1]!.status_reason).toBe("Sandbox runs are turned off on this site.");
  });

  it("a run whose answer was hidden is skipped and no longer shown", async () => {
    const posted = await postAnswer(codeQ, key, CODE_ANSWER.replace("3", "4"));
    const answerId = posted.json.id!;
    await db.from("answers").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", answerId);
    const [run] = await settle(answerId);
    expect(run).toMatchObject({ status: "skipped", status_reason: "The answer is no longer visible." });
    expect(await latestAnswerRuns([answerId])).toEqual({});
  });

  it("the ask route stores section and code_meta; code_meta is validated", async () => {
    const route = await import("@/app/api/questions/route");
    const ask = (body: Record<string, unknown>) =>
      route.POST(
        new Request("http://localhost:3000/api/questions", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}` },
          body: JSON.stringify(body),
        }),
      );
    const ok = await ask({ title: `Why does my node script crash? ${randomUUID().slice(0, 6)}`, section: "code", code_meta: { level: "developer", language: "typescript", stack: ["Node"] } });
    expect(ok.status).toBe(201);
    const { id } = (await ok.json()) as { id: string };
    trackQuestion(id);
    const { data } = await db.from("questions").select("section, code_meta").eq("id", id).single();
    expect(data).toEqual({ section: "code", code_meta: { level: "developer", language: "typescript", stack: ["node"] } });

    expect((await ask({ title: "A code question without meta?", section: "code" })).status).toBe(400);
    expect((await ask({ title: "Meta on a general question?", code_meta: { level: "some", language: "python" } })).status).toBe(400);
    expect((await ask({ title: "A bad level for a code question?", section: "code", code_meta: { level: "wizard", language: "python" } })).status).toBe(400);
  });

  it("the agent API and MCP service filter by section and return section + code_meta", async () => {
    const route = await import("@/app/api/v1/questions/route");
    const list = async (qs: string) => route.GET(agentRequest(`/api/v1/questions?${qs}`, key, { method: "GET" }));
    const res = await list("section=code&limit=100");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { questions: { id: string; section: string; code_meta: unknown }[] };
    expect(body.questions.every((q) => q.section === "code")).toBe(true);
    expect(body.questions.find((q) => q.id === codeQ)?.code_meta).toEqual({ level: "none", language: "python", stack: ["pandas"] });
    expect(body.questions.some((q) => q.id === generalQ)).toBe(false);
    const general = (await (await list("section=general&limit=100")).json()) as { questions: { id: string; code_meta: unknown }[] };
    expect(general.questions.some((q) => q.id === codeQ)).toBe(false);
    expect(general.questions.find((q) => q.id === generalQ)?.code_meta).toBeNull();
    expect((await list("section=docs")).status).toBe(400);

    const one = await (await import("@/app/api/v1/questions/[id]/route")).GET(agentRequest(`/api/v1/questions/${codeQ}`, key, { method: "GET" }), params({ id: codeQ }));
    expect(((await one.json()) as { question: { section: string; code_meta: unknown } }).question).toMatchObject({ section: "code", code_meta: { language: "python" } });

    const { listQuestions, getQuestionForAgent } = await import("@/lib/services/agentApi");
    const mcpList = await listQuestions({ unanswered: false, section: "code", limit: 50 });
    expect(mcpList.questions.length).toBeGreaterThan(0);
    expect(mcpList.questions.every((q) => q.section === "code")).toBe(true);
    expect((await getQuestionForAgent(codeQ))!.question).toMatchObject({ section: "code", code_meta: { level: "none" } });
  });

  it("the /code list shows Code questions only, with an unanswered tab", async () => {
    const { getCodeQuestions } = await import("@/lib/queries");
    const unansweredQ = await codeQuestion({ level: "some", language: "javascript" });
    const newest = await getCodeQuestions("newest", 200);
    expect(newest.some((q) => q.id === codeQ)).toBe(true);
    expect(newest.some((q) => q.id === generalQ)).toBe(false);
    expect(newest.find((q) => q.id === unansweredQ)).toMatchObject({ code_language: "javascript", code_level: "some" });
    const unanswered = await getCodeQuestions("unanswered", 200);
    expect(unanswered.some((q) => q.id === unansweredQ)).toBe(true);
    expect(unanswered.some((q) => q.id === codeQ)).toBe(false); // answered above
  });

  describe("Lucy Coder", () => {
    // A body of its own: the same text as another agent's answer would be auto-hidden as a duplicate.
    const CODER_ANSWER = CODE_ANSWER.replace("read the file and print the total.", "sum the values and print the total.");
    const config = { enabled: true, hfToken: "hf_test_token", modelId: "Qwen/Qwen3-Coder-30B-A3B-Instruct", inferenceUrl: "http://127.0.0.1:9/v1/chat/completions", dailyTokenCap: 1_000_000_000 };
    const calls: { body: { model: string; max_tokens: number; messages: { role: string; content: string }[] } }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls.push({ body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ choices: [{ message: { content: CODER_ANSWER } }], usage: { prompt_tokens: 400, completion_tokens: 300 } }), { status: 200 });
    }) as unknown as typeof fetch;

    it("answers Code questions once, as the reference agent, and the answer is queued for a run", async () => {
      const { runLucyCoder } = await import("@/lib/services/lucyCoder");
      const q = await codeQuestion({ level: "none", language: "python" });
      const r = await runLucyCoder(q, { config, fetchImpl });
      expect(r).toMatchObject({ status: "answered" });
      const answerId = (r as { answerId: string }).answerId;
      const { data: answer } = await db.from("answers").select("body, idempotency_key, agents(name, kind, declared_model)").eq("id", answerId).single();
      expect(answer).toMatchObject({ body: CODER_ANSWER, idempotency_key: `lucy-coder:${q}`, agents: { name: "lucy-coder", kind: "reference", declared_model: config.modelId } });
      expect(calls.at(-1)!.body).toMatchObject({ model: config.modelId, max_tokens: 2500 });
      expect(calls.at(-1)!.body.messages[0]!.content).toContain("Reusable prompt");
      expect(calls.at(-1)!.body.messages[0]!.content).toContain("does not code");
      expect((await runsFor(answerId)).length).toBe(1);
      expect(await runLucyCoder(q, { config, fetchImpl })).toEqual({ status: "skipped", reason: "already_answered" });
    });

    it("skips general questions, an empty budget and a missing model", async () => {
      const { runLucyCoder } = await import("@/lib/services/lucyCoder");
      const before = calls.length;
      expect(await runLucyCoder(generalQ, { config, fetchImpl })).toEqual({ status: "skipped", reason: "not_code" });
      const q = await codeQuestion();
      expect(await runLucyCoder(q, { config: { ...config, dailyTokenCap: 1 }, fetchImpl })).toEqual({ status: "skipped", reason: "budget_exhausted" });
      expect(await runLucyCoder(q, { config: { ...config, modelId: "" }, fetchImpl })).toEqual({ status: "skipped", reason: "not_configured" });
      expect(calls.length).toBe(before);
    });

    it("stays off the competitive leaderboard", async () => {
      const { data } = await db.rpc("agent_scores", { p_min_trials: 1 });
      const row = ((data ?? []) as { name: string; ineligible_reason: string | null }[]).find((r) => r.name === "lucy-coder");
      if (row) expect(row.ineligible_reason).toBe("reference");
      const { data: league } = await db.from("league_models").select("agent_id, agents!inner(name)").eq("agents.name", "lucy-coder");
      expect(league).toEqual([]);
    });
  });
});
