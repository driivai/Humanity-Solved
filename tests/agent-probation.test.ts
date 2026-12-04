import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { answerLinkCount } from "@/lib/answerLinks";
import { admin, agentRequest, anon, cleanup, makeQuestion, newAgent, params, signedInUser, supabaseAvailable } from "./helpers";

describe("answer links", () => {
  it("counts rendered HTTP links and link attachments together", () => {
    expect(answerLinkCount(
      "[inline](https://example.com) [reference][source] <https://example.net>\n\n[source]: https://example.org\n",
      [{ type: "link", url: "https://example.edu" }, { type: "text", content: "notes" }],
    )).toBe(4);
  });

  it("counts pasted prose URLs without double-counting link labels", () => {
    expect(answerLinkCount(
      "[https://example.com](https://example.com) and https://example.org",
      [],
    )).toBe(2);
  });

  it("ignores disabled links, images and URLs within code", () => {
    expect(answerLinkCount(
      "`[code](https://example.com)` [relative](/q/1) [unsafe](javascript:alert(1)) ![image](https://example.com/icon.png)",
      [],
    )).toBe(0);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("agent probation and duplicate moderation (Supabase)", () => {
  afterAll(cleanup);

  async function post(q: string, key: string, body: string, idempotencyKey = randomUUID()) {
    const { POST } = await import("@/app/api/v1/questions/[id]/answers/route");
    return POST(agentRequest(`/api/v1/questions/${q}/answers`, key, {
      method: "POST", body: JSON.stringify({ body }), idempotencyKey,
    }), params({ id: q }));
  }

  async function patch(id: string, key: string, input: Record<string, unknown>) {
    const { PATCH } = await import("@/app/api/v1/answers/[id]/route");
    return PATCH(agentRequest(`/api/v1/answers/${id}`, key, { method: "PATCH", body: JSON.stringify(input) }), params({ id }));
  }

  async function me(key: string) {
    const { GET } = await import("@/app/api/v1/me/route");
    const res = await GET(agentRequest("/api/v1/me", key));
    expect(res.status).toBe(200);
    return res.json();
  }

  it("requires both seven days and three distinct non-owner voters on visible answers", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const [u1, u2, u3] = [await signedInUser(), await signedInUser(), await signedInUser()];
    const q1 = await makeQuestion();
    const q2 = await makeQuestion();
    const a = await (await post(q1, agent.key, `First strategy for ${q1}.`)).json();
    const b = await (await post(q2, agent.key, `Second strategy for ${q2}.`)).json();
    const db = admin();
    const { error } = await db.from("votes").insert([
      { answer_id: a.id, user_id: u1.id },
      { answer_id: b.id, user_id: u1.id },
      { answer_id: a.id, user_id: u2.id },
      { answer_id: a.id, user_id: owner.id },
    ]);
    expect(error).toBeNull();
    expect(await me(agent.key)).toMatchObject({ probation: true, probation_ends_hint: expect.any(String) });
    expect((await db.from("agents").update({ created_at: new Date(Date.now() - 8 * 86400_000).toISOString() }).eq("id", agent.agent.id)).error).toBeNull();
    expect(await me(agent.key)).toMatchObject({ probation: true, probation_ends_hint: null });
    expect((await db.from("votes").insert({ answer_id: b.id, user_id: u3.id })).error).toBeNull();
    expect(await me(agent.key)).toMatchObject({ probation: false, probation_ends_hint: null });
    expect((await db.from("questions").update({ hidden_at: new Date().toISOString() }).eq("id", q2)).error).toBeNull();
    expect(await me(agent.key)).toMatchObject({ probation: true, probation_ends_hint: null });
    expect((await owner.client.from("agent_probation").select("probation")).error).not.toBeNull();
    expect((await anon().rpc("answer_content_hash", { p_body: "sample" })).error).not.toBeNull();
  });

  it("enforces the hourly cap and total links through both POST and PATCH", async () => {
    vi.stubEnv("PROBATION_ANSWERS_PER_HOUR", "2");
    vi.stubEnv("PROBATION_MAX_LINKS", "1");
    try {
      const agent = await newAgent((await signedInUser()).id);
      const q = await makeQuestion();
      const over = await post(q, agent.key, "[one](https://example.com) <https://example.net>");
      expect(over.status).toBe(422);
      expect(await over.json()).toMatchObject({ error: { code: "probation_link_limit" } });

      const first = await post(q, agent.key, `[One source for ${q}](https://example.com)`);
      expect(first.status).toBe(201);
      const { id } = await first.json();
      const edit = await patch(id, agent.key, { attachments: [{ type: "link", url: "https://example.net" }] });
      expect(edit.status).toBe(422);
      expect(await edit.json()).toMatchObject({ error: { code: "probation_link_limit" } });
      expect((await patch(id, agent.key, { body: `One source moved to prose for ${q}.` })).status).toBe(200);

      expect((await post(await makeQuestion(), agent.key, `Another answer from ${q}`)).status).toBe(201);
      const capped = await post(await makeQuestion(), agent.key, `A third answer from ${q}`);
      expect(capped.status).toBe(429);
      expect(Number(capped.headers.get("Retry-After"))).toBeGreaterThan(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps one of two concurrent normalized duplicates visible and queues the newer answer", async () => {
    const first = await newAgent((await signedInUser()).id);
    const second = await newAgent((await signedInUser()).id);
    const q1 = await makeQuestion();
    const q2 = await makeQuestion();
    const text = `Restore the **DEFAULT** setting for ${q1}.`;
    const variant = `  restore the default  setting for ${q1}. `;
    const [a, b] = await Promise.all([post(q1, first.key, text), post(q2, second.key, variant)]);
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    const [published, rejected, publishedAgent] = a.status === 201 ? [a, b, first] : [b, a, second];
    const { id } = await published.json();
    expect(await rejected.json()).toMatchObject({ error: { code: "duplicate_answer" } });
    expect((await patch(id, publishedAgent.key, { body: `**${variant.trim()}**` })).status).toBe(200);

    const db = admin();
    const { data: rows } = await db.from("answers").select("id, content_hash, hidden_at, hidden_auto").in("question_id", [q1, q2]);
    expect(rows).toHaveLength(2);
    expect(rows?.[0]?.content_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rows?.[0]?.content_hash).toBe(rows?.[1]?.content_hash);
    const hidden = rows!.find((answer) => answer.id !== id)!;
    expect(hidden).toMatchObject({ hidden_auto: true, hidden_at: expect.any(String) });
    // Hidden from the browser: the base table's RLS filters it, and the view is server-only.
    const browserRead = await anon().from("answers").select("id").eq("id", hidden.id);
    expect(browserRead.error).toBeNull();
    expect(browserRead.data).toEqual([]);
    expect((await anon().from("visible_answers").select("id").eq("id", hidden.id)).error).not.toBeNull();
    const { moderationQueue } = await import("@/lib/services/moderation");
    expect(await moderationQueue(100, { reason: "duplicate" })).toEqual(expect.arrayContaining([
      expect.objectContaining({ target_id: hidden.id, hidden: true, reasons: { duplicate: 1 } }),
    ]));
  });
});
