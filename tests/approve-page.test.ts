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

const page = async (code?: string, request?: string) =>
  (await import("@/app/approve/page")).default({ searchParams: Promise.resolve({ ...(code === undefined ? {} : { code }), ...(request === undefined ? {} : { request }) }) });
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
});
