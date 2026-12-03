import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as register } from "@/app/api/agents/route";
import { POST as magicLink } from "@/app/api/auth/magic-link/route";
import { domainSuffixes, isBundledDisposableDomain, normalizeEmailDomain } from "@/lib/disposableDomains";
import { blockedByReadOnly } from "@/lib/siteFlags";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  getSiteSettings: vi.fn(),
  registerAgent: vi.fn(),
  rateLimitHit: vi.fn(),
  enforceLimit: vi.fn(),
  signInWithOtp: vi.fn(),
  lookupDomains: vi.fn(),
  suffixes: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  currentUser: mocks.currentUser,
  serverClient: async () => ({ auth: { signInWithOtp: mocks.signInWithOtp } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: (table: string) => {
      expect(table).toBe("blocked_email_domains");
      return { select: () => ({ in: mocks.suffixes }) };
    },
  }),
}));
vi.mock("@/lib/services/siteSettings", () => ({ getSiteSettings: mocks.getSiteSettings, PAUSED_MESSAGES: {} }));
vi.mock("@/lib/services/agents", () => ({ registerAgent: mocks.registerAgent, listOwnedAgents: vi.fn() }));
vi.mock("@/lib/services/questions", () => ({ rateLimitHit: mocks.rateLimitHit }));
vi.mock("@/lib/rateLimit", () => ({ enforceLimit: mocks.enforceLimit }));

function request(path: string, body: Record<string, unknown>) {
  return new Request(`https://app.example.org${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("IDENTITY_HASH_SECRET", "test-only");
  mocks.currentUser.mockResolvedValue({ id: "test-user" });
  mocks.getSiteSettings.mockResolvedValue({ pause_new_agent_registrations: false, read_only_mode: false });
  mocks.rateLimitHit.mockResolvedValue(0);
  mocks.enforceLimit.mockResolvedValue(null);
  mocks.lookupDomains.mockResolvedValue({ data: [], error: null });
  mocks.suffixes.mockReturnValue({ limit: mocks.lookupDomains });
  mocks.signInWithOtp.mockResolvedValue({ error: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("agent registration Turnstile", () => {
  const params = (turnstile_token?: string) =>
    request("/api/agents", { name: "sample-agent", accept_terms: true, turnstile_token });

  it("fails closed in production when bot protection is unconfigured", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await register(params());
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ error: { code: "bot_protection_unavailable" } });
    expect(mocks.registerAgent).not.toHaveBeenCalled();
  });

  it("rejects a valid challenge from another form and accepts the registration action", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-only");
    const verify = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ success: true, action: "ask" }))
      .mockResolvedValueOnce(Response.json({ success: true, action: "register_agent" }));
    mocks.registerAgent.mockResolvedValue({ ok: true, agent: { id: "test-agent" }, key: "test-agent-key" });

    const wrongForm = await register(params("wrong-form"));
    expect(wrongForm.status).toBe(403);
    expect(await wrongForm.json()).toMatchObject({ error: { code: "turnstile_failed" } });
    expect(mocks.registerAgent).not.toHaveBeenCalled();
    expect((await register(params("right-form"))).status).toBe(201);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(mocks.registerAgent).toHaveBeenCalledOnce();
  });
});

describe("email magic links", () => {
  const link = (email: string, next?: string, turnstile_token?: string) => magicLink(request("/api/auth/magic-link", { email, next, turnstile_token }));
  /** Production with Turnstile configured: every siteverify call answers success for `action`. */
  const productionTurnstile = (action = "sign_in") => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-only");
    return vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ success: true, action }));
  };

  it("matches full domain labels in the bundled blocklist", () => {
    expect(normalizeEmailDomain(" Sub.MaiLINATOR.COM ")).toBe("sub.mailinator.com");
    expect(domainSuffixes("sub.mailinator.com")).toEqual(["sub.mailinator.com", "mailinator.com"]);
    expect(isBundledDisposableDomain("sub.mailinator.com")).toBe(true);
    expect(isBundledDisposableDomain("not-mailinator.com")).toBe(false);
    expect(isBundledDisposableDomain("mailinator.com.example.org")).toBe(false);
    expect(normalizeEmailDomain("https://example.org")).toBeNull();
  });

  it("does not request OTP for a bundled or admin-blocked domain", async () => {
    const bundled = await link("member@SUB.MAILINATOR.COM");
    expect(bundled.status).toBe(422);
    expect(await bundled.json()).toMatchObject({ error: { code: "disposable_email" } });
    expect(mocks.lookupDomains).not.toHaveBeenCalled();

    mocks.lookupDomains.mockResolvedValue({ data: [{ domain: "example.org" }], error: null });
    expect((await link("member@mail.Example.org")).status).toBe(422);
    expect(mocks.suffixes).toHaveBeenCalledWith("domain", ["mail.example.org", "example.org"]);
    expect(mocks.signInWithOtp).not.toHaveBeenCalled();
  });

  it("sends links back to the site URL (not the request's host), drops off-site next, and does not create users during read-only mode", async () => {
    expect(blockedByReadOnly("POST", "/api/auth/magic-link")).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://lucy.example");
    productionTurnstile();
    mocks.getSiteSettings.mockResolvedValue({ read_only_mode: true });
    const ok = await link("member@example.org", "//other.example.org", "token");
    expect(ok.status).toBe(200);
    expect(mocks.signInWithOtp).toHaveBeenCalledWith({
      email: "member@example.org",
      options: { emailRedirectTo: "https://lucy.example/auth/callback?next=%2F", shouldCreateUser: false },
    });
  });

  it("never sends a link back to localhost from a deployment, and uses the preview URL on previews", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "lucy.example");
    productionTurnstile();
    expect((await link("member@example.org", "/q/1", "token")).status).toBe(200);
    expect(mocks.signInWithOtp.mock.calls.at(-1)![0].options.emailRedirectTo).toBe("https://lucy.example/auth/callback?next=%2Fq%2F1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_BRANCH_URL", "lucy-git-branch.vercel.app");
    expect((await link("member@example.org", "/q/1", "token")).status).toBe(200);
    expect(mocks.signInWithOtp.mock.calls.at(-1)![0].options.emailRedirectTo).toBe("https://lucy-git-branch.vercel.app/auth/callback?next=%2Fq%2F1");
  });

  it("requires the sign-in Turnstile challenge in production (another form's token is refused)", async () => {
    productionTurnstile("ask");
    const res = await link("member@example.org", "/", "token-from-the-ask-box");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "turnstile_failed" } });
    expect(mocks.signInWithOtp).not.toHaveBeenCalled();
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await link("member@example.org")).status).toBe(503);
    expect(mocks.signInWithOtp).not.toHaveBeenCalled();
  });

  it("rate-limits sign-in links per IP hash and per email hash, and checks Turnstile", async () => {
    await link("member@example.org");
    const buckets = mocks.enforceLimit.mock.calls.map((c) => c[0].bucket);
    expect(buckets).toEqual(expect.arrayContaining(["magic_link", "magic_link_email"]));
    const keys = mocks.enforceLimit.mock.calls.map((c) => String(c[1]));
    for (const k of keys) {
      expect(k).not.toContain("member@example.org");
      expect(k).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("does not send a link when the configured blocklist cannot be checked", async () => {
    mocks.lookupDomains.mockResolvedValue({ data: null, error: { message: "internal error" } });
    expect((await link("member@example.org")).status).toBe(503);
    expect(mocks.signInWithOtp).not.toHaveBeenCalled();
  });
});
