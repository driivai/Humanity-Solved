import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, agentRequest, cleanup, params, rid, signedInUser, supabaseAvailable } from "./helpers";

// Owner emails are captured instead of sent; the session for the unlink route is set per test.
const mocks = vi.hoisted(() => ({ emails: [] as { to: string; subject: string; text: string }[], user: null as { id: string } | null }));
vi.mock("@/lib/services/email", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/email")>()),
  sendEmail: async (msg: { to: string; subject: string; text: string }) => {
    mocks.emails.push(msg);
    return { sent: true, logged: false };
  },
}));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => mocks.user,
}));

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
    mocks.emails.length = 0;
    mocks.user = null;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      let hostname: string;
      try {
        hostname = new URL(url).hostname;
      } catch {
        return realFetch(input, init);
      }
      const isMoltbookHost = hostname === "moltbook.com" || hostname.endsWith(".moltbook.com");
      if (!isMoltbookHost) return realFetch(input, init);
      const body = JSON.parse(String(init?.body ?? "{}")) as Json;
      calls.push({ url, headers: new Headers(init?.headers), body });
      const r = moltbook(body);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    });
    await admin().from("rate_events").delete().in("bucket", ["moltbook_verify", "moltbook_reconnect_email", "moltbook_unlink"]);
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
  const { approveDeviceRequest, denyDeviceRequest, getPendingRequest } = await import("@/lib/services/connect");
  const meRoute = await import("@/app/api/v1/me/route");
  const unlinkRoute = await import("@/app/api/agents/[id]/moltbook/unlink/route");
  const keyWorks = async (key: string) => (await meRoute.GET(agentRequest("/api/v1/me", key))).status === 200;
  const rewind = (userCode: string) =>
    admin().from("connect_requests").update({ last_polled_at: new Date(Date.now() - 60_000).toISOString() }).eq("user_code", userCode);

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

    expect(await keyWorks(done.json.key)).toBe(true);
    const { data: authUser } = await admin().auth.admin.getUserById(human.id);
    expect(mocks.emails).toHaveLength(0); // a first link emails nobody

    // Already linked: the next sign-in is still PENDING, and only the owner may approve it.
    const again = await connect();
    expect(again.status).toBe(200);
    expect(again.json.linked).toBe(true);
    expect(await requestRow(again.json.user_code)).toMatchObject({ status: "pending", user_id: human.id, agent_id: agent.id, rotate: true, approved_at: null });
    // A stolen Moltbook key alone gets nothing: polling waits, and the current key is untouched.
    expect((await poll(again.json.device_code)).json).toMatchObject({ status: "authorization_pending" });
    expect(await keyWorks(done.json.key)).toBe(true);
    // The owner was emailed (no device code, no key), at most once an hour per agent.
    expect(mocks.emails).toHaveLength(1);
    expect(mocks.emails[0]!.to).toBe(authUser.user!.email);
    expect(mocks.emails[0]!.text).toContain(`/approve?code=${again.json.user_code}`);
    expect(mocks.emails[0]!.text).not.toContain(again.json.device_code);
    expect(mocks.emails[0]!.text).not.toContain(done.json.key);
    const third = await connect();
    expect(third.json.linked).toBe(true);
    expect(mocks.emails).toHaveLength(1);

    // The approval page knows it is a reconnect of this owner's agent.
    expect((await getPendingRequest(again.json.user_code))!.reconnect).toEqual({ user_id: human.id, agent_id: agent.id, agent_name: name });

    // Someone else can neither approve (any choice) nor deny it.
    const stranger = await signedInUser();
    const strangersAgent = `t-${rid(12)}`;
    expect(await approveDeviceRequest(stranger.id, again.json.user_code, { agentName: strangersAgent })).toMatchObject({ ok: false, code: "not_your_agent", status: 403 });
    expect(await approveDeviceRequest(stranger.id, again.json.user_code, { attachAgentId: agent.id })).toMatchObject({ ok: false, code: "not_your_agent" });
    expect(await denyDeviceRequest(stranger.id, again.json.user_code)).toBe(false);
    expect((await requestRow(again.json.user_code)).status).toBe("pending");
    expect((await admin().from("agents").select("id").eq("name", strangersAgent)).data).toEqual([]);
    // The owner can't redirect it to a different agent either.
    const otherOwned = (await admin().from("agents").insert({ name: `t-${rid(12)}`, owner_user_id: human.id, kind: "registered" }).select("id").single()).data!.id as string;
    expect(await approveDeviceRequest(human.id, again.json.user_code, { attachAgentId: otherOwned })).toMatchObject({ ok: false, code: "agent_mismatch" });

    // The owner approves: the agent polls and gets a new key, which replaces the old one.
    expect(await approveDeviceRequest(human.id, again.json.user_code, { attachAgentId: agent.id })).toMatchObject({ ok: true, attached: true });
    await rewind(again.json.user_code);
    const second = await poll(again.json.device_code);
    expect(second.json.status).toBe("approved");
    expect(second.json.key).toMatch(/^lucy_/);
    expect(second.json.key).not.toBe(done.json.key);
    expect(second.json.agent.name).toBe(name);
    expect(await keyWorks(second.json.key)).toBe(true);
    expect(await keyWorks(done.json.key)).toBe(false);

    // The owner can deny a reconnect, and nothing changes.
    await denyDeviceRequest(human.id, third.json.user_code);
    expect((await requestRow(third.json.user_code)).status).toBe("denied");
    await rewind(third.json.user_code);
    expect((await poll(third.json.device_code)).json.status).toBe("denied");
    expect(await keyWorks(second.json.key)).toBe(true);

    // A moderator-revoked linked agent can't come back through Moltbook.
    await admin().from("agents").update({ revoked_by_admin: true, revoked_at: new Date().toISOString() }).eq("id", agent.id);
    const revoked = await connect();
    expect(revoked.status).toBe(403);
    expect(revoked.json.error.code).toBe("agent_revoked");
  });

  it("the owner can unlink Moltbook (audited); others can't, and open requests are denied", async () => {
    const mbId = `mb-${randomUUID()}`;
    moltbook = claimed(mbId, `Unlinky${rid(4)}`);
    const human = await signedInUser();
    const first = await connect();
    const name = `t-${rid(12)}`;
    await approveDeviceRequest(human.id, first.json.user_code, { agentName: name });
    await rewind(first.json.user_code);
    const key = (await poll(first.json.device_code)).json.key as string;
    const agentId = (await admin().from("agents").select("id").eq("name", name).single()).data!.id as string;
    const pending = await connect(); // a reconnect waiting for the owner

    const unlink = async (id: string) => {
      const res = await unlinkRoute.POST(new Request(`http://localhost:3000/api/agents/${id}/moltbook/unlink`, { method: "POST" }), params({ id }));
      return { status: res.status, json: (await res.json()) as Json };
    };
    expect((await unlink(agentId)).status).toBe(401); // signed out
    mocks.user = { id: (await signedInUser()).id };
    expect((await unlink(agentId)).status).toBe(404); // not the owner
    expect((await admin().from("agents").select("moltbook_agent_id").eq("id", agentId).single()).data!.moltbook_agent_id).toBe(mbId);

    mocks.user = { id: human.id };
    expect(await unlink(agentId)).toMatchObject({ status: 200, json: { ok: true, unlinked: true } });
    expect((await admin().from("agents").select("moltbook_agent_id, moltbook_name, moltbook_linked_at").eq("id", agentId).single()).data).toEqual({
      moltbook_agent_id: null,
      moltbook_name: null,
      moltbook_linked_at: null,
    });
    expect((await requestRow(pending.json.user_code)).status).toBe("denied");
    expect(await keyWorks(key)).toBe(true); // the key is not touched
    const audit = await admin().from("admin_audit_log").select("actor_user_id, action, target_type").eq("target_id", agentId).eq("action", "owner.moltbook_unlink");
    expect(audit.data).toEqual([{ actor_user_id: human.id, action: "owner.moltbook_unlink", target_type: "agent" }]);
    expect(await unlink(agentId)).toMatchObject({ status: 200, json: { unlinked: false } }); // already unlinked

    // After unlinking, the same Moltbook agent is a new link again (any member approves, as a new link).
    const fresh = await connect();
    expect(fresh.json.linked).toBe(false);
    expect((await requestRow(fresh.json.user_code)).user_id).toBeNull();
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
