import { beforeEach, describe, expect, it, vi } from "vitest";

// /approve requires a session: signed-out visitors bounce through /login and come back to the
// same request. Nothing about a code is looked up before that.
const mocks = vi.hoisted(() => ({ getPendingAuthorization: vi.fn(), currentUser: vi.fn(), getPendingRequest: vi.fn(), deviceConnectStatus: vi.fn(), rateLimitHit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/services/connect", () => ({
  getPendingRequest: mocks.getPendingRequest,
  deviceConnectStatus: mocks.deviceConnectStatus,
  newAgentsPaused: async () => null,
}));
vi.mock("@/lib/services/oauth", () => ({ getPendingAuthorization: mocks.getPendingAuthorization }));
vi.mock("@/lib/services/questions", () => ({ rateLimitHit: mocks.rateLimitHit }));
vi.mock("@/lib/services/moderation", () => ({ isSuspended: async () => false }));
vi.mock("@/lib/services/agents", () => ({ listOwnedAgents: async () => [] }));
vi.mock("@/lib/services/profile", () => ({ getProfile: async () => ({ username: "ada" }) }));

const hosted = vi.hoisted(() => ({ getConnection: vi.fn(), pickerModels: vi.fn(), configured: true }));
vi.mock("@/lib/services/hfConnections", () => ({ getConnection: hosted.getConnection }));
vi.mock("@/lib/services/modelCatalog", () => ({ pickerModels: hosted.pickerModels }));
vi.mock("@/lib/hfOAuth", () => ({ hfOAuthConfigured: () => hosted.configured }));
vi.mock("@/lib/tokenCrypto", () => ({ hostedTokensConfigured: () => hosted.configured }));

const page = async (code?: string, request?: string, extra: Record<string, string> = {}) =>
  (await import("@/app/approve/page")).default({
    searchParams: Promise.resolve({ ...(code === undefined ? {} : { code }), ...(request === undefined ? {} : { request }), ...extra }),
  });
/** The props of the first element of the given component in a rendered tree. */
function findProps(node: unknown, name: string): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) return node.map((n) => findProps(n, name)).find(Boolean) ?? null;
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  const type = el.type as { name?: string } | string | undefined;
  if (typeof type === "function" && (type as { name?: string }).name === name) return el.props ?? {};
  return findProps(el.props?.children, name);
}
const redirectTarget = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const digest = (e as { digest?: string }).digest ?? "";
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
    throw e;
  }
  return null;
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rateLimitHit.mockResolvedValue(0);
});

describe("/approve", () => {
  it("bounces signed-out visitors through sign-in and back to the same code", async () => {
    mocks.currentUser.mockResolvedValue(null);
    expect(await redirectTarget(page("lucy-bcdf-ghjk"))).toBe(`/login?next=${encodeURIComponent("/approve?code=LUCY-BCDF-GHJK")}`);
    expect(await redirectTarget(page())).toBe(`/login?next=${encodeURIComponent("/approve")}`);
    // A hostile "code" never reaches the redirect.
    expect(await redirectTarget(page("//evil.example"))).toBe(`/login?next=${encodeURIComponent("/approve")}`);
    expect(mocks.getPendingRequest).not.toHaveBeenCalled();
    expect(mocks.rateLimitHit).not.toHaveBeenCalled();
  });

  it("MCP OAuth requests bounce through sign-in the same way and are only loaded with a session", async () => {
    const id = "00000000-0000-4000-8000-0000000000aa";
    mocks.currentUser.mockResolvedValue(null);
    expect(await redirectTarget(page(undefined, id))).toBe(`/login?next=${encodeURIComponent(`/approve?request=${id}`)}`);
    expect(await redirectTarget(page(undefined, "../../evil"))).toBe(`/login?next=${encodeURIComponent("/approve")}`);
    expect(mocks.getPendingAuthorization).not.toHaveBeenCalled();
    mocks.currentUser.mockResolvedValue({ id: "user-1" });
    mocks.getPendingAuthorization.mockResolvedValue(null);
    await page(undefined, id);
    expect(mocks.getPendingAuthorization).toHaveBeenCalledExactlyOnceWith(id);
  });

  it("MCP OAuth consent passes the return address and its trust level to the panel, never as part of the client's name", async () => {
    const id = "00000000-0000-4000-8000-0000000000aa";
    mocks.currentUser.mockResolvedValue({ id: "user-1" });
    const pending = { id, client_name: "Claude", redirect_uri: "https://evil.example/cb", returns_to: "evil.example", trust: "unverified", expires_at: new Date(Date.now() + 600_000).toISOString() };
    mocks.getPendingAuthorization.mockResolvedValue(pending);
    const unverified = findProps(await page(undefined, id), "OAuthApprove") as { view: Record<string, unknown> };
    expect(unverified.view.returnsTo).toEqual({ label: "evil.example", trust: "unverified" });
    expect(unverified.view.clientLabel).toBe("Claude (MCP)");
    expect(unverified.view.endpoint).toBe("/api/oauth/approve");
    expect(unverified.view.payload).toEqual({ request_id: id });

    mocks.getPendingAuthorization.mockResolvedValue({ ...pending, redirect_uri: "https://claude.ai/api/mcp/auth_callback", returns_to: "claude.ai", trust: "verified" });
    expect((findProps(await page(undefined, id), "OAuthApprove") as { view: Record<string, unknown> }).view.returnsTo).toEqual({ label: "claude.ai", trust: "verified" });
    mocks.getPendingAuthorization.mockResolvedValue({ ...pending, redirect_uri: "http://127.0.0.1:5555/cb", returns_to: "an app on this computer", trust: "loopback" });
    expect((findProps(await page(undefined, id), "OAuthApprove") as { view: Record<string, unknown> }).view.returnsTo).toEqual({ label: "an app on this computer", trust: "loopback" });
  });

  it("the device-code flow has no return address line", async () => {
    mocks.currentUser.mockResolvedValue({ id: "user-1" });
    mocks.getPendingRequest.mockResolvedValue({ user_code: "LUCY-BCDF-GHJK", client_type: "cli", client_name: "project-lucy cli on host", suggested_name: null, declared_model: null, expires_at: new Date(Date.now() + 600_000).toISOString(), source: "device", reconnect: null });
    const props = findProps(await page("LUCY-BCDF-GHJK"), "DeviceApprove") as { view: Record<string, unknown> };
    expect(props.view.returnsTo).toBeUndefined();
    expect(props.view.clientName).toBe("project-lucy cli on host");
  });

  it("limits code lookups per signed-in user", async () => {
    mocks.currentUser.mockResolvedValue({ id: "user-1" });
    mocks.rateLimitHit.mockResolvedValue(120);
    expect(await redirectTarget(page("LUCY-BCDF-GHJK"))).toBeNull();
    expect(mocks.rateLimitHit).toHaveBeenCalledWith("connect_lookup", "user-1", 60, 3600);
    expect(mocks.getPendingRequest).not.toHaveBeenCalled();
  });

  it("looks a well-formed code up for a signed-in user", async () => {
    mocks.currentUser.mockResolvedValue({ id: "user-1" });
    mocks.getPendingRequest.mockResolvedValue(null);
    mocks.deviceConnectStatus.mockResolvedValue(null);
    await page("lucy bcdf ghjk");
    expect(mocks.getPendingRequest).toHaveBeenCalledExactlyOnceWith("LUCY-BCDF-GHJK");
  });

  it("hosted requests need a session, a Hugging Face connection and an allowlisted model before any consent is shown", async () => {
    const query = { hosted: "1", model: "Qwen/Qwen3-32B", name: "my-qwen", cap: "7", topics: "bikes,tires" };
    const render = async (extra: Record<string, string> = query) => {
      const shell = (await page(undefined, undefined, extra)) as { props: { children: { type: (p: unknown) => Promise<unknown>; props: unknown } } };
      const inner = shell.props.children;
      return inner.type(inner.props);
    };
    hosted.configured = true;
    // Signed out: back to the hosted page (which re-checks the connection), nothing looked up.
    mocks.currentUser.mockResolvedValue(null);
    expect(await redirectTarget(page(undefined, undefined, query))).toBe(`/login?next=${encodeURIComponent("/agents/connect/hosted")}`);
    expect(hosted.getConnection).not.toHaveBeenCalled();

    mocks.currentUser.mockResolvedValue({ id: "user-1" });
    // Denied: bad parameters, no connection, a model that isn't offered.
    hosted.getConnection.mockResolvedValue({ id: "c1", hf_username: "hfuser", needs_reconnect: false });
    hosted.pickerModels.mockResolvedValue([{ id: "Qwen/Qwen3-32B" }]);
    expect(findProps(await render({ ...query, model: "../../etc" }), "HostedApprove")).toBeNull();
    expect(findProps(await render({ ...query, cap: "500" }), "HostedApprove")).toBeNull();
    expect(findProps(await render({ ...query, model: "other/unlisted" }), "HostedApprove")).toBeNull();
    hosted.getConnection.mockResolvedValue(null);
    expect(findProps(await render(), "HostedApprove")).toBeNull();
    hosted.getConnection.mockResolvedValue({ id: "c1", hf_username: "hfuser", needs_reconnect: true });
    expect(findProps(await render(), "HostedApprove")).toBeNull();

    // Allowed: the consent panel posts to the hosted endpoint, offers no existing agent to take over.
    hosted.getConnection.mockResolvedValue({ id: "c1", hf_username: "hfuser", needs_reconnect: false });
    const props = findProps(await render(), "HostedApprove") as { view: Record<string, unknown> };
    expect(props.view).toMatchObject({
      endpoint: "/api/hosted/agents",
      payload: { model_id: "Qwen/Qwen3-32B", daily_cap: "7", topics: "bikes, tires" },
      declaredModel: "Qwen/Qwen3-32B",
      defaultName: "my-qwen",
      agents: [],
      newAgentBlocked: null,
    });
    expect(String(props.view.clientName)).toContain("@hfuser");
    expect(String(props.view.grants)).toContain("up to 7 answers a day");
    // The device-code and MCP paths were never consulted.
    expect(mocks.getPendingRequest).not.toHaveBeenCalled();
    expect(mocks.getPendingAuthorization).not.toHaveBeenCalled();
  });

  describe("Moltbook reconnects", () => {
    const base = {
      user_code: "LUCY-BCDF-GHJK",
      client_type: "other",
      client_name: "Moltbook",
      suggested_name: null,
      declared_model: null,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      source: "moltbook",
      moltbook_name: "molty",
      moltbook_owner_handle: "owner_x",
    };
    const reconnect = { user_id: "owner-1", agent_id: "00000000-0000-4000-8000-0000000000ab", agent_name: "fixer" };

    it("someone other than the linked agent's owner sees 'Not your agent' and no approval form", async () => {
      mocks.currentUser.mockResolvedValue({ id: "stranger" });
      mocks.getPendingRequest.mockResolvedValue({ ...base, reconnect });
      const tree = await page("LUCY-BCDF-GHJK");
      expect(findProps(tree, "DeviceApprove")).toBeNull();
      expect(JSON.stringify(tree)).toContain("Not your agent");
    });

    it("the owner is asked to reconnect that agent, with the key-replacement warning data", async () => {
      mocks.currentUser.mockResolvedValue({ id: "owner-1" });
      mocks.getPendingRequest.mockResolvedValue({ ...base, reconnect });
      const props = findProps(await page("LUCY-BCDF-GHJK"), "DeviceApprove") as { view: Record<string, unknown> };
      expect(props.view.reconnect).toEqual({ agentId: reconnect.agent_id, agentName: "fixer", moltbookName: "molty" });
      expect(props.view.clientLabel).toBe("Moltbook agent @molty");
      expect(props.view.clientName).toBe("owned by X @owner_x");
    });

    it("a first-time Moltbook link is open to any signed-in member and says reconnects need approval", async () => {
      mocks.currentUser.mockResolvedValue({ id: "anyone" });
      mocks.getPendingRequest.mockResolvedValue({ ...base, reconnect: null });
      const props = findProps(await page("LUCY-BCDF-GHJK"), "DeviceApprove") as { view: Record<string, unknown> };
      expect(props.view.reconnect).toBeUndefined();
      expect(props.view.grants).toMatch(/still need your approval/);
    });
  });
});
