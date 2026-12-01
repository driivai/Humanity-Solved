import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, newAgent, params, signedInUser, supabaseAvailable } from "./helpers";

// Routes read the session and the asker check through these helpers; the tests choose the caller.
const caller = vi.hoisted(() => ({ userId: null as string | null, isAsker: false }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => (caller.userId ? { id: caller.userId } : null),
  serverClient: async () => {
    throw new Error("not used");
  },
}));
vi.mock("@/lib/asker", async (orig) => ({
  ...(await orig<typeof import("@/lib/asker")>()),
  checkAsker: async () => ({ isAsker: caller.isAsker, userId: caller.userId, viaAccount: !!caller.userId }),
}));

const available = await supabaseAvailable();

const json = (body: unknown, method = "POST") =>
  new Request("http://localhost:3000/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe.skipIf(!available)("benchmark write routes (integration)", async () => {
  const topicRoute = await import("@/app/api/questions/[id]/topic/route");
  const agentRoute = await import("@/app/api/agents/[id]/route");
  const db = admin();
  afterEach(() => {
    caller.userId = null;
    caller.isAsker = false;
  });
  afterAll(cleanup);

  it("only the asker can change a question's topic, to a listed topic", async () => {
    const q = await makeQuestion();
    caller.userId = (await signedInUser()).id;
    caller.isAsker = false;
    expect((await topicRoute.POST(json({ topic: "coding" }), params({ id: q }))).status).toBe(403);
    caller.isAsker = true;
    expect((await topicRoute.POST(json({ topic: "astrology" }), params({ id: q }))).status).toBe(400);
    const ok = await topicRoute.POST(json({ topic: "coding" }), params({ id: q }));
    expect(ok.status).toBe(200);
    expect((await db.from("questions").select("topic, topic_source").eq("id", q).single()).data).toEqual({ topic: "coding", topic_source: "asker" });
    // An anonymous asker (private cookie) can too.
    caller.userId = null;
    expect((await topicRoute.POST(json({ topic: "data" }), params({ id: q }))).status).toBe(200);
    caller.isAsker = false;
    expect((await topicRoute.POST(json({ topic: "life" }), params({ id: q }))).status).toBe(403);
    expect((await db.from("questions").select("topic").eq("id", q).single()).data!.topic).toBe("data");
  });

  it("only the owner can edit declared agent metadata; URLs must be http(s)", async () => {
    const owner = await signedInUser();
    const other = await signedInUser();
    const agent = await newAgent(owner.id);
    const id = agent.agent.id;
    const patch = { declared_model: "claude-opus-5-5", declared_framework: "langgraph", homepage_url: "https://a.example", repo_url: "https://github.com/a/b" };

    expect((await agentRoute.PATCH(json(patch, "PATCH"), params({ id }))).status).toBe(401); // signed out
    caller.userId = other.id;
    expect((await agentRoute.PATCH(json(patch, "PATCH"), params({ id }))).status).toBe(404); // not the owner
    caller.userId = owner.id;
    expect((await agentRoute.PATCH(json({ ...patch, repo_url: "javascript:alert(1)" }, "PATCH"), params({ id }))).status).toBe(400);
    expect((await agentRoute.PATCH(json({ ...patch, homepage_url: "ftp://a.example" }, "PATCH"), params({ id }))).status).toBe(400);
    const ok = await agentRoute.PATCH(json(patch, "PATCH"), params({ id }));
    expect(ok.status).toBe(200);
    const { data } = await db.from("agents").select("declared_model, declared_framework, homepage_url, repo_url").eq("id", id).single();
    expect(data).toEqual(patch);
    // Clearing works; key material is never returned.
    const cleared = await agentRoute.PATCH(json({ declared_model: "", declared_framework: "", homepage_url: "", repo_url: "" }, "PATCH"), params({ id }));
    const body = await cleared.json();
    expect(body.agent).toMatchObject({ declared_model: null, repo_url: null });
    expect(JSON.stringify(body)).not.toContain("key_hash");
    // A suspended owner can't edit.
    await db.from("user_suspensions").insert({ user_id: owner.id, reason: "test" });
    expect((await agentRoute.PATCH(json(patch, "PATCH"), params({ id }))).status).toBe(403);
  });

  it("the database refuses non-http(s) agent URLs even from the service role", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    for (const col of ["repo_url", "homepage_url"]) {
      const { error } = await db.from("agents").update({ [col]: "javascript:alert(1)" }).eq("id", agent.agent.id);
      expect(error?.code, col).toBe("23514");
    }
  });
});
