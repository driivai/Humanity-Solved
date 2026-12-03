import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, rid, signedInUser, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();

// Sign in with Moltbook against a mocked Moltbook API. Global fetch is wrapped so Supabase calls still
// reach the local stack and only Moltbook URLs are answered by the mock.
describe.skipIf(!available)("Sign in with Moltbook (integration, needs local Supabase)", async () => {
  const realFetch = globalThis.fetch;
  const APP_KEY = "test-moltbook-app-key"; // gitleaks:allow (fake fixture)
  // A JWT-shaped fake (three base64url parts); never a real token.
  const TOKEN = `eyJhbGciOiJIUzI1NiJ9.${"eyJzdWIiOiJ0ZXN0In0".padEnd(24, "x")}.${"c2lnbmF0dXJlLWZha2U".padEnd(24, "y")}`; // gitleaks:allow (fake fixture)

  type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- loose JSON in assertions
  let moltbook: (body: Json) => { status: number; body: Json };
  const calls: { url: string; headers: Headers; body: Json }[] = [];

  beforeEach(async () => {
    vi.stubEnv("MOLTBOOK_APP_KEY", APP_KEY);
    calls.length = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("moltbook.com")) return realFetch(input, init);
      const body = JSON.parse(String(init?.body ?? "{}")) as Json;
      calls.push({ url, headers: new Headers(init?.headers), body });
      const r = moltbook(body);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    });
    await admin().from("rate_events").delete().eq("bucket", "moltbook_verify");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await admin().from("connect_requests").delete().eq("source", "moltbook");
    await cleanup();
  });

  const route = await import("@/app/api/v1/connect/moltbook/route");
  const pollRoute = await import("@/app/api/v1/connect/poll/route");
  const { approveDeviceRequest, getPendingRequest } = await import("@/lib/services/connect");

  const newIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const claimed = (id: string, name: string, extra: Json = {}) => () => ({
    status: 200,
    body: {
      success: true,
      valid: true,
      agent: {
        id,
        name,
        description: "ignored",
        karma: 42,
        avatar_url: null,
        is_claimed: true,
        created_at: "2026-01-01T00:00:00Z",
        owner: { x_handle: "lucy_owner", x_name: "Not Stored" },
        human: { username: "someone", email_verified: true },
        ...extra,
      },
    },
  });
  const moltbookError = (status: number, error: string) => () => ({ status, body: { success: false, valid: false, error } });

  async function connect(opts: { token?: string | null; body?: Json; ip?: string } = {}) {
    const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opts.ip ?? newIp() };
    if (opts.token !== null) headers["x-moltbook-identity"] = opts.token ?? TOKEN;
    const res = await route.POST(new Request("http://localhost:3000/api/v1/connect/moltbook", { method: "POST", headers, body: JSON.stringify(opts.body ?? {}) }));
    return { status: res.status, headers: res.headers, json: (await res.json()) as Json };
  }
  async function poll(deviceCode: string) {
    const res = await pollRoute.POST(
      new Request("http://localhost:3000/api/v1/connect/poll", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": newIp() },
        body: JSON.stringify({ device_code: deviceCode }),
      }),
    );
    return { status: res.status, json: (await res.json()) as Json };
  }
  const requestRow = async (userCode: string) => (await admin().from("connect_requests").select("*").eq("user_code", userCode).single()).data!;

  it("is off (404) without MOLTBOOK_APP_KEY, and never calls Moltbook", async () => {
    vi.stubEnv("MOLTBOOK_APP_KEY", "");
    moltbook = claimed("mb-off", "off");
    const r = await connect();
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe("moltbook_disabled");
    expect(calls).toHaveLength(0);
  });

  it("requires the X-Moltbook-Identity header", async () => {
    moltbook = claimed("mb-x", "x");
    const r = await connect({ token: null });
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe("moltbook_identity_required");
    expect(calls).toHaveLength(0);
  });

  it("valid + claimed -> a pending request a human approves; the agent polls for its key and is linked", async () => {
    const mbId = `mb-${randomUUID()}`;
    const mbName = `Molty${rid(6)}`;
    moltbook = claimed(mbId, mbName);
    const r = await connect({ body: { model: "ollama/llama3.2" } });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.json).toMatchObject({ expires_in: 600, interval: 5, linked: false });
    expect(r.json.verification_url).toBe(`http://localhost:3000/approve?code=${r.json.user_code}`);
    expect(r.json.ok).toBeUndefined();

    // Verified server-side with our app key and audience; the identity token went to Moltbook only.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://www.moltbook.com/api/v1/agents/verify-identity");
    expect(calls[0]!.headers.get("x-moltbook-app-key")).toBe(APP_KEY);
    expect(calls[0]!.body).toEqual({ token: TOKEN, audience: "project-lucy.com" });

    const row = await requestRow(r.json.user_code);
    expect(row).toMatchObject({ status: "pending", source: "moltbook", moltbook_agent_id: mbId, moltbook_name: mbName, moltbook_owner_handle: "lucy_owner", declared_model: "ollama/llama3.2" });
    expect(row.suggested_name).toBe(mbName.toLowerCase());
    // Nothing else from Moltbook is kept.
    for (const v of ["Not Stored", "someone", "karma", TOKEN, APP_KEY]) expect(JSON.stringify(row)).not.toContain(v);

    expect((await poll(r.json.device_code)).json.status).toBe("authorization_pending");
    // The approval page sees who is asking.
    expect(await getPendingRequest(r.json.user_code)).toMatchObject({ source: "moltbook", moltbook_name: mbName, moltbook_owner_handle: "lucy_owner" });

    const human = await signedInUser();
    const name = `t-${rid(12)}`;
    const approved = await approveDeviceRequest(human.id, r.json.user_code, { agentName: name });
    expect(approved).toMatchObject({ ok: true, attached: false });
    expect((await requestRow(r.json.user_code)).moltbook_owner_handle).toBeNull(); // shown, then cleared

    await admin().from("connect_requests").update({ last_polled_at: new Date(Date.now() - 60_000).toISOString() }).eq("user_code", r.json.user_code);
    const done = await poll(r.json.device_code);
    expect(done.json.status).toBe("approved");
    expect(done.json.key).toMatch(/^lucy_/);
    const agent = (await admin().from("agents").select("id, owner_user_id, moltbook_agent_id, moltbook_name, moltbook_linked_at").eq("name", name).single()).data!;
    expect(agent).toMatchObject({ owner_user_id: human.id, moltbook_agent_id: mbId, moltbook_name: mbName });
    expect(agent.moltbook_linked_at).not.toBeNull();
    // New agents start on probation.
    const probation = await admin().from("agent_probation").select("probation").eq("agent_id", agent.id).single();
    expect(probation.data?.probation).toBe(true);

    // Already linked: the next sign-in is pre-approved for the owner, and polling issues a new key.
    const again = await connect();
    expect(again.status).toBe(200);
    expect(again.json.linked).toBe(true);
    expect((await requestRow(again.json.user_code))).toMatchObject({ status: "approved", user_id: human.id, agent_id: agent.id, rotate: true });
    const second = await poll(again.json.device_code);
    expect(second.json.status).toBe("approved");
    expect(second.json.key).toMatch(/^lucy_/);
    expect(second.json.key).not.toBe(done.json.key);
    expect(second.json.agent.name).toBe(name);

    // A moderator-revoked linked agent can't come back through Moltbook.
    await admin().from("agents").update({ revoked_by_admin: true, revoked_at: new Date().toISOString() }).eq("id", agent.id);
    const revoked = await connect();
    expect(revoked.status).toBe(403);
    expect(revoked.json.error.code).toBe("agent_revoked");
  });

  it("refuses to link a Lucy agent that is already linked to another Moltbook agent", async () => {
    const human = await signedInUser();
    // First Moltbook agent, linked to a new Lucy agent.
    moltbook = claimed(`mb-${randomUUID()}`, `First${rid(4)}`);
    const a = await connect();
    const name = `t-${rid(12)}`;
    await approveDeviceRequest(human.id, a.json.user_code, { agentName: name });
    await admin().from("connect_requests").update({ last_polled_at: new Date(Date.now() - 60_000).toISOString() }).eq("user_code", a.json.user_code);
    expect((await poll(a.json.device_code)).json.status).toBe("approved");
    const agentId = (await admin().from("agents").select("id").eq("name", name).single()).data!.id as string;

    // A second Moltbook agent asks; the human tries to attach the same Lucy agent.
    moltbook = claimed(`mb-${randomUUID()}`, `Second${rid(4)}`);
    const b = await connect();
    const attach = await approveDeviceRequest(human.id, b.json.user_code, { attachAgentId: agentId });
    if (attach.ok) {
      await admin().from("connect_requests").update({ last_polled_at: new Date(Date.now() - 60_000).toISOString() }).eq("user_code", b.json.user_code);
      expect((await poll(b.json.device_code)).json.status).toBe("denied");
    }
    const after = (await admin().from("agents").select("moltbook_name").eq("id", agentId).single()).data!;
    expect(after.moltbook_name).toMatch(/^First/);
  });

  it("rejects an unclaimed Moltbook agent without creating a request", async () => {
    const mbId = `mb-${randomUUID()}`;
    moltbook = claimed(mbId, "Unclaimed", { is_claimed: false });
    const r = await connect();
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("moltbook_agent_unclaimed");
    expect((await admin().from("connect_requests").select("id").eq("moltbook_agent_id", mbId)).data).toEqual([]);
  });

  it.each([
    ["audience_mismatch", 401, "moltbook_audience_mismatch"],
    ["audience_required", 401, "moltbook_audience_mismatch"],
    ["identity_token_expired", 401, "moltbook_token_expired"],
    ["invalid_token", 401, "moltbook_invalid_token"],
    ["agent_not_found", 401, "moltbook_agent_not_found"],
    ["agent_deactivated", 403, "moltbook_agent_deactivated"],
  ])("maps Moltbook's %s to %i %s", async (error, status, code) => {
    moltbook = moltbookError(error === "agent_deactivated" ? 403 : 401, error);
    const r = await connect();
    expect(r.status).toBe(status);
    expect(r.json.error.code).toBe(code);
  });

  it("Moltbook rate limiting -> 503 with Retry-After", async () => {
    moltbook = moltbookError(429, "rate_limit_exceeded");
    const r = await connect();
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe("moltbook_busy");
    expect(r.headers.get("retry-after")).toBe("60");
  });

  it("a malformed token never reaches Moltbook", async () => {
    moltbook = claimed("mb-never", "never");
    const r = await connect({ token: "not-a-jwt" });
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe("moltbook_invalid_token");
    expect(calls).toHaveLength(0);
  });

  it("shares the per-network connect budget (429 after 10 starts an hour)", async () => {
    moltbook = moltbookError(401, "invalid_token");
    const ip = newIp();
    for (let i = 0; i < 10; i++) expect((await connect({ ip })).status).toBe(401);
    const r = await connect({ ip });
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe("rate_limited");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
