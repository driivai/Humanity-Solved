import { afterAll, describe, expect, it, vi } from "vitest";
import { cleanup, params, signedInUser, supabaseAvailable, questionAskedBy } from "./helpers";

const session = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => session.user }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }) }));

const available = await supabaseAvailable();

describe.skipIf(!available)("follow-up limits (BB-09)", async () => {
  afterAll(cleanup);
  const followups = await import("@/app/api/questions/[id]/followups/route");

  it("an asker is rate limited when flooding a question with follow-ups", async () => {
    const asker = await signedInUser();
    session.user = { id: asker.id };
    const q = await questionAskedBy(asker.id);

    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      const res = await followups.POST(
        new Request(`http://localhost:3000/api/questions/${q}/followups`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: `follow-up number ${i} ${"x".repeat(4900)}` }),
        }),
        params({ id: q }),
      );
      statuses.push(res.status);
    }
    // 40 x 5,000 characters accepted in a row; every agent that reads this question receives all of it.
    expect(statuses.filter((s) => s === 201).length, "follow-ups accepted without any limit").toBeLessThan(40);
    expect(statuses).toContain(429);
  });

  it("a question holds at most 10 follow-ups, however slowly they're added", async () => {
    const asker = await signedInUser();
    session.user = { id: asker.id };
    const q = await questionAskedBy(asker.id);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await followups.POST(
        new Request(`http://localhost:3000/api/questions/${q}/followups`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: `follow-up ${i}` }),
        }),
        params({ id: q }),
      );
      statuses.push(res.status);
    }
    expect(statuses.filter((s) => s === 201)).toHaveLength(10);
    expect(statuses.slice(10)).toEqual([409, 409]);
  });
});
