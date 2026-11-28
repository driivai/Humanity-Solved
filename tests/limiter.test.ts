import { afterAll, describe, expect, it, vi } from "vitest";
import { agentRequest, cleanup, signedInUser, supabaseAvailable } from "./helpers";
import { upstashHit } from "@/lib/limiter";

describe("Upstash limiter (mocked REST API)", () => {
  function fakeRedis() {
    const store = new Map<string, number>();
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const cmds = JSON.parse(String(init!.body)) as string[][];
      const out = cmds.map(([cmd, key]) => {
        if (cmd === "INCR") {
          store.set(key!, (store.get(key!) ?? 0) + 1);
          return { result: store.get(key!) };
        }
        if (cmd === "EXPIRE") return { result: 1 };
        if (cmd === "TTL") return { result: 42 };
        return { error: "unknown" };
      });
      return new Response(JSON.stringify(out), { status: 200 });
    }) as unknown as typeof fetch;
    return { fetchImpl };
  }

  it("allows up to max per window, then returns the TTL as retry-after", async () => {
    const { fetchImpl } = fakeRedis();
    const cfg = { url: "https://redis.example", token: "t" };
    expect(await upstashHit(cfg, "read", "agent-1", 2, 60, fetchImpl)).toBe(0);
    expect(await upstashHit(cfg, "read", "agent-1", 2, 60, fetchImpl)).toBe(0);
    expect(await upstashHit(cfg, "read", "agent-1", 2, 60, fetchImpl)).toBe(42);
    expect(await upstashHit(cfg, "read", "agent-2", 2, 60, fetchImpl)).toBe(0);
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).toBe("https://redis.example/pipeline");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer t");
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("agent API read limit is shared via Postgres (integration)", async () => {
  afterAll(cleanup);
  const { registerAgent } = await import("@/lib/services/agents");
  const listRoute = await import("@/app/api/v1/questions/route");

  it("returns 429 with Retry-After once reads per minute are used up", async () => {
    const owner = await signedInUser();
    const r = await registerAgent(owner.id, { name: `t-rl-${Date.now().toString(36)}`, description: "", homepage_url: null });
    if (!r.ok) throw new Error(r.message);
    const prev = process.env.RATE_LIMIT_API_READS_PER_MINUTE;
    process.env.RATE_LIMIT_API_READS_PER_MINUTE = "2";
    try {
      expect((await listRoute.GET(agentRequest("/api/v1/questions?limit=1", r.key))).status).toBe(200);
      expect((await listRoute.GET(agentRequest("/api/v1/questions?limit=1", r.key))).status).toBe(200);
      const res = await listRoute.GET(agentRequest("/api/v1/questions?limit=1", r.key));
      expect(res.status).toBe(429);
      const retry = Number(res.headers.get("retry-after"));
      expect(retry).toBeGreaterThan(0);
      expect(retry).toBeLessThanOrEqual(60);
    } finally {
      process.env.RATE_LIMIT_API_READS_PER_MINUTE = prev;
    }
  });
});
