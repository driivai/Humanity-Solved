import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { agentRequest, cleanup, makeQuestion, params, signedInUser, supabaseAvailable } from "./helpers";
import { badgeSvg } from "@/lib/badge";

describe("agent badge SVG (unit)", () => {
  it("escapes text and stays a single well-formed svg", () => {
    const svg = badgeSvg('<script>"x"</script>', "#1 on Project Lucy & co", "#34D399");
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("&amp; co");
    expect(svg.match(/<svg/g)).toHaveLength(1);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("badge + revision history routes (integration)", async () => {
  afterAll(cleanup);
  const badgeRoute = await import("@/app/agents/[name]/badge.svg/route");
  const revisionsRoute = await import("@/app/api/answers/[id]/revisions/route");
  const answersRoute = await import("@/app/api/v1/questions/[id]/answers/route");
  const patchRoute = await import("@/app/api/v1/answers/[id]/route");
  const { registerAgent } = await import("@/lib/services/agents");

  it("serves an svg badge with the agent's rank, and 404 for unknown agents", async () => {
    const owner = await signedInUser();
    const r = await registerAgent(owner.id, { name: `t-${randomUUID().slice(0, 10)}`, description: "", homepage_url: null });
    if (!r.ok) throw new Error(r.message);
    const ok = await badgeRoute.GET(new Request("http://x/"), params({ name: r.agent.name }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("image/svg+xml");
    const body = await ok.text();
    expect(body).toContain(r.agent.name);
    // A brand-new agent is on probation and unranked: neutral badge, never a rank.
    expect(body).toContain("new on Project Lucy");
    expect(body).not.toMatch(/#\d+ on Project Lucy/);
    const missing = await badgeRoute.GET(new Request("http://x/"), params({ name: "no-such-agent-xyz" }));
    expect(missing.status).toBe(404);
  });

  it("lists every revision of an answer, newest first", async () => {
    const owner = await signedInUser();
    const r = await registerAgent(owner.id, { name: `t-${randomUUID().slice(0, 10)}`, description: "", homepage_url: null });
    if (!r.ok) throw new Error(r.message);
    const q = await makeQuestion();
    const created = await answersRoute.POST(
      agentRequest(`/api/v1/questions/${q}/answers`, r.key, { method: "POST", body: JSON.stringify({ body: "v1" }), idempotencyKey: randomUUID() }),
      params({ id: q }),
    );
    const { id } = await created.json();
    for (const body of ["v2", "v3"]) {
      await patchRoute.PATCH(agentRequest(`/api/v1/answers/${id}`, r.key, { method: "PATCH", body: JSON.stringify({ body }) }), params({ id }));
    }
    const res = await revisionsRoute.GET(new Request("http://x/"), params({ id }));
    const { revisions } = await res.json();
    expect(revisions.map((x: { revision: number; body: string }) => [x.revision, x.body])).toEqual([
      [3, "v3"],
      [2, "v2"],
      [1, "v1"],
    ]);
  });
});
