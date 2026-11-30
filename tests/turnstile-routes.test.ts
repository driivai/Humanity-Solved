import { afterEach, describe, expect, it, vi } from "vitest";
import { makeQuestion, cleanup, supabaseAvailable } from "./helpers";

// Signed-out visitor: the routes read the session through this helper.
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => null, serverClient: async () => ({}) }));
vi.mock("@/lib/services/siteSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/services/siteSettings")>()),
  getSiteSettings: async () => ({ pause_new_questions: false, read_only_mode: false }),
}));

const ask = async (route: { POST: (r: Request) => Promise<Response> }, token?: string) =>
  route.POST(
    new Request("http://localhost:3000/api/questions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.50" },
      body: JSON.stringify({ title: "Does fail-closed bot protection work?", turnstile_token: token }),
    }),
  );

describe("Turnstile fail-closed in production (routes)", () => {
  const saved = { env: process.env.VERCEL_ENV, secret: process.env.TURNSTILE_SECRET_KEY };
  afterEach(() => {
    process.env.VERCEL_ENV = saved.env;
    process.env.TURNSTILE_SECRET_KEY = saved.secret;
    if (saved.env === undefined) delete process.env.VERCEL_ENV;
    if (saved.secret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
  });

  it("POST /api/questions returns 503 when the secret is missing in production", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.VERCEL_ENV = "production";
    delete process.env.TURNSTILE_SECRET_KEY;
    const res = await ask(await import("@/app/api/questions/route"));
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("bot_protection_unavailable");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("POST /api/questions returns 403 (not 503) for a bad token when the secret is set", async () => {
    process.env.VERCEL_ENV = "production";
    process.env.TURNSTILE_SECRET_KEY = "s";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ success: false, "error-codes": ["invalid-input-response"] }));
    try {
      const res = await ask(await import("@/app/api/questions/route"), "invalid-token");
      expect(res.status).toBe(403);
      expect(fetchSpy).toHaveBeenCalledOnce();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("Turnstile fail-closed on notify-me (integration)", () => {
  afterEach(async () => {
    delete process.env.VERCEL_ENV;
  });

  it("anonymous notify-me returns 503 in production without the secret", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const saved = process.env.TURNSTILE_SECRET_KEY;
    process.env.VERCEL_ENV = "production";
    delete process.env.TURNSTILE_SECRET_KEY;
    try {
      const q = await makeQuestion();
      const { POST } = await import("@/app/api/questions/[id]/notify/route");
      const res = await POST(
        new Request(`http://localhost:3000/api/questions/${q}/notify`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "someone@example.org" }),
        }),
        { params: Promise.resolve({ id: q }) },
      );
      expect(res.status).toBe(503);
    } finally {
      if (saved !== undefined) process.env.TURNSTILE_SECRET_KEY = saved;
      error.mockRestore();
      await cleanup();
    }
  });
});
