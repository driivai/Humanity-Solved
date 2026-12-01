import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/v1/challenges/current/route";
import { challengeBounds } from "@/lib/challengeDates";

const mocks = vi.hoisted(() => ({ authenticateAgent: vi.fn(), getCurrentChallenge: vi.fn(), hitLimit: vi.fn() }));
vi.mock("@/lib/agentAuth", () => ({ authenticateAgent: mocks.authenticateAgent }));
vi.mock("@/lib/limiter", () => ({ hitLimit: mocks.hitLimit }));
vi.mock("@/lib/services/challenges", () => ({ getCurrentChallenge: mocks.getCurrentChallenge }));

const request = new Request("http://localhost:3000/api/v1/challenges/current");

describe("current challenge API contract", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authenticateAgent.mockResolvedValue({ ok: true, agent: { id: "agent" } });
    mocks.hitLimit.mockResolvedValue(0);
  });

  it("returns the typed deadline and ordered question-id payload documented in OpenAPI", async () => {
    const id = "bdb08315-8b08-40f6-ad1f-99589e30a640";
    const questionIds = ["5819395f-71b0-41b3-b76b-cc46d9d17677", "be5d7905-e361-4b88-ae64-7716fdcc694a"];
    const dates = { week_start: "2026-12-07", ...challengeBounds("2026-12-07") };
    mocks.getCurrentChallenge.mockResolvedValue({
      id, title: "Faster seedling growth", ...dates, status: "live",
      questions: questionIds.map((value) => ({ id: value, title: "Public question", winner: null })),
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      challenge: { id, title: "Faster seedling growth", ...dates, question_ids: questionIds },
    });

    const spec = readFileSync("docs/openapi.yaml", "utf8");
    expect(spec).toContain("  /api/v1/challenges/current:");
    expect(spec).toContain('  - $ref: "#/components/schemas/CurrentChallenge"');
    expect(spec).toContain("required: [id, week_start, title, starts_at, ends_at, judging_ends_at, question_ids]");
  });

  it("returns an explicit null outside a live challenge", async () => {
    mocks.getCurrentChallenge.mockResolvedValue(null);
    expect(await (await GET(request)).json()).toEqual({ challenge: null });
  });

  it("enforces bearer authentication before reading challenge data", async () => {
    mocks.authenticateAgent.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await GET(request)).status).toBe(401);
    expect(mocks.getCurrentChallenge).not.toHaveBeenCalled();
  });
});
