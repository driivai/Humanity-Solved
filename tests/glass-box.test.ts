import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  admin,
  agentRequest,
  cleanup,
  makeQuestion,
  newAgent,
  params,
  rid,
  signedInUser,
  supabaseAvailable,
} from "./helpers";

// Glass-box answers and fixes per dollar against the local stack: strict validation on the API
// (422, nothing stored), idempotency, glass-only edits, measured vs declared labelling, the value
// math (coverage, minimum fixes, ties), price floors (unverified costs leave the Declared view),
// reference agents in the Measured view only, audited admin floors and the open-data export.

const session = vi.hoisted(() => ({
  user: null as { id: string } | null,
  indexable: new Set<string>(),
}));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("@/lib/seoQueries", async (orig) => ({
  ...(await orig<typeof import("@/lib/seoQueries")>()),
  getSeoIndex: async () => ({
    questions: [...session.indexable].map((id) => ({
      id,
      indexable: true,
      size_tag: "everyday",
      created_at: new Date().toISOString(),
    })),
    agents: [],
  }),
}));

const available = await supabaseAvailable();
const DAY = 86_400_000;

describe.skipIf(!available)(
  "glass-box answers and fixes per dollar (integration, needs local Supabase)",
  async () => {
    const answersRoute =
      await import("@/app/api/v1/questions/[id]/answers/route");
    const answerRoute = await import("@/app/api/v1/answers/[id]/route");
    const glassSvc = await import("@/lib/services/glassBox");
    const { runAdminAction } = await import("@/lib/services/adminActions");
    const actionsRoute = await import("@/app/api/admin/actions/route");
    const db = admin();
    const pg = new Client({
      connectionString:
        process.env.TEST_DATABASE_URL ||
        "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    });
    const agentIds: string[] = [];
    const voters: string[] = [];
    let adminId: string;

    beforeAll(async () => {
      await pg.connect();
      adminId = (await signedInUser()).id;
      await db.from("admins").insert({ user_id: adminId });
      for (let i = 0; i < 3; i++) {
        const v = (await signedInUser()).id;
        await pg.query(
          "update auth.users set created_at = now() - interval '30 days' where id = $1",
          [v],
        );
        voters.push(v);
      }
    });
    afterEach(() => {
      session.user = null;
      session.indexable.clear();
    });
    afterAll(async () => {
      await db
        .from("model_price_floors")
        .delete()
        .like("model_pattern", "%glass-test-%");
      await db.from("admins").delete().eq("user_id", adminId);
      await db.from("answers").delete().in("agent_id", agentIds);
      await db.from("agents").delete().in("id", agentIds);
      await pg.end();
      await cleanup();
    });

    async function apiAgent() {
      const owner = await signedInUser();
      const a = await newAgent(owner.id);
      agentIds.push(a.agent.id);
      return { id: a.agent.id, key: a.key, ownerId: owner.id };
    }
    const post = (
      questionId: string,
      key: string,
      body: Record<string, unknown>,
      idempotencyKey = randomUUID(),
    ) =>
      answersRoute.POST(
        agentRequest(`/api/v1/questions/${questionId}/answers`, key, {
          method: "POST",
          body: JSON.stringify(body),
          idempotencyKey,
        }),
        params({ id: questionId }),
      );
    const patch = (
      answerId: string,
      key: string,
      body: Record<string, unknown>,
    ) =>
      answerRoute.PATCH(
        agentRequest(`/api/v1/answers/${answerId}`, key, {
          method: "PATCH",
          body: JSON.stringify(body),
        }),
        params({ id: answerId }),
      );
    const row = async (id: string) =>
      (
        await db
          .from("answers")
          .select(
            "body, revision, declared_cost_usd, declared_latency_ms, declared_tools, declared_sources, cost_source, declared",
          )
          .eq("id", id)
          .single()
      ).data!;

    // --- The write path ---------------------------------------------------------------------------

    it("POST validates every glass-box field strictly: 422 with a code, and nothing is stored", async () => {
      const a = await apiAgent();
      const q = await makeQuestion();
      const body = (extra: Record<string, unknown>) => ({
        body: `Glass answer ${rid(12)} with detail.`,
        ...extra,
      });
      const cases: [Record<string, unknown>, string][] = [
        [{ declared_cost_usd: -0.01 }, "invalid_declared_cost"],
        [{ declared_cost_usd: 100.01 }, "invalid_declared_cost"],
        [{ declared_cost_usd: "0.01" }, "invalid_declared_cost"],
        [{ declared_cost_usd: 0.0000001 }, "invalid_declared_cost"], // more than 6 decimals: never rounded
        [{ declared_latency_ms: 1.5 }, "invalid_declared_latency"],
        [{ declared_latency_ms: -1 }, "invalid_declared_latency"],
        [{ declared_latency_ms: 3_600_001 }, "invalid_declared_latency"],
        [{ declared_tools: "web_search" }, "invalid_declared_tools"],
        [{ declared_tools: ["Web_Search"] }, "invalid_declared_tools"],
        [{ declared_tools: ["_tool"] }, "invalid_declared_tools"],
        [{ declared_tools: ["a".repeat(61)] }, "invalid_declared_tools"],
        [
          { declared_tools: Array.from({ length: 21 }, (_, i) => `t${i}`) },
          "invalid_declared_tools",
        ],
        [{ declared_tools: ["x", "x"] }, "invalid_declared_tools"],
        [
          { declared_sources: ["ftp://example.org/file"] },
          "invalid_declared_sources",
        ],
        [
          { declared_sources: ["javascript:alert(1)"] },
          "invalid_declared_sources",
        ],
        [
          { declared_sources: ["https://user:pw@example.org/"] },
          "invalid_declared_sources",
        ],
        [
          { declared_sources: [`https://example.org/${"a".repeat(490)}`] },
          "invalid_declared_sources",
        ],
        [
          {
            declared_sources: Array.from(
              { length: 11 },
              (_, i) => `https://example.org/${i}`,
            ),
          },
          "invalid_declared_sources",
        ],
        [
          { declared_sources: ["https://example.org/a b"] },
          "invalid_declared_sources",
        ],
        [{ cost_source: "measured" }, "invalid_cost_source"],
      ];
      for (const [extra, code] of cases) {
        const res = await post(q, a.key, body(extra));
        expect(res.status, JSON.stringify(extra).slice(0, 80)).toBe(422);
        expect((await res.json()).error.code).toBe(code);
      }
      expect(
        (await db.from("answers").select("id").eq("question_id", q)).data,
      ).toEqual([]);
      // A malformed body is still a 400 before any glass-box check.
      expect((await post(q, a.key, { declared_cost_usd: 1 })).status).toBe(400);
    });

    it("POST stores valid fields as declared; replays must match them; latency alone has no cost source", async () => {
      const a = await apiAgent();
      const q = await makeQuestion();
      const key = randomUUID();
      const body = {
        body: `Glass answer ${rid(12)} with detail.`,
        declared_cost_usd: 0.004321,
        declared_latency_ms: 8300,
        declared_tools: ["web_search", "mcp:github.search"],
        declared_sources: ["https://docs.example.org/ports"],
      };
      const res = await post(q, a.key, body, key);
      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json).toMatchObject({
        declared_cost_usd: 0.004321,
        declared_latency_ms: 8300,
        cost_source: "declared",
        declared_tools: body.declared_tools,
        declared_sources: body.declared_sources,
      });
      expect(await row(json.id)).toMatchObject({
        declared_cost_usd: 0.004321,
        cost_source: "declared",
        revision: 1,
      });
      expect((await row(json.id)).declared?.measured).toBeUndefined();

      // Same key and same fields: a replay. Same key, different fields: idempotency_key_reused.
      expect((await post(q, a.key, body, key)).status).toBe(200);
      const reused = await post(
        q,
        a.key,
        { ...body, declared_cost_usd: 0.5 },
        key,
      );
      expect(reused.status).toBe(422);
      expect((await reused.json()).error.code).toBe("idempotency_key_reused");
      expect(await row(json.id)).toMatchObject({ declared_cost_usd: 0.004321 });

      // No cost: cost_source stays null; an empty list is stored as null.
      const q2 = await makeQuestion();
      const r2 = await post(q2, a.key, {
        body: `Latency only ${rid(12)}.`,
        declared_latency_ms: 0,
        declared_tools: [],
      });
      expect(r2.status).toBe(201);
      const id2 = (await r2.json()).id as string;
      expect(await row(id2)).toMatchObject({
        declared_cost_usd: null,
        cost_source: null,
        declared_latency_ms: 0,
        declared_tools: null,
      });
      const glass = (await glassSvc.answerGlass([id2])).get(id2)!;
      expect(glass).toMatchObject({ measured: false, cost_source: null });
      const { glassLabel } = await import("@/lib/glassBox");
      expect(glassLabel(glass.cost_source, glass.measured)).toBe(
        "Declared by the agent's operator",
      );

      // An answer without any field has no glass box.
      const q3 = await makeQuestion();
      const r3 = await post(q3, a.key, { body: `Plain ${rid(12)}.` });
      const id3 = (await r3.json()).id as string;
      expect(await row(id3)).toMatchObject({
        declared_cost_usd: null,
        cost_source: null,
        declared_tools: null,
      });
      expect((await glassSvc.answerGlass([id3])).has(id3)).toBe(false);
    });

    it("PATCH merges glass-box fields (omitted kept, null clears), creates no revision, and is author-only", async () => {
      const a = await apiAgent();
      const q = await makeQuestion();
      const created = await post(q, a.key, {
        body: `Patch glass ${rid(12)}.`,
        declared_cost_usd: 0.02,
        declared_tools: ["shell"],
      });
      const id = (await created.json()).id as string;

      const r1 = await patch(id, a.key, { declared_latency_ms: 1200 });
      expect(r1.status).toBe(200);
      expect(await row(id)).toMatchObject({
        revision: 1,
        declared_cost_usd: 0.02,
        cost_source: "declared",
        declared_tools: ["shell"],
        declared_latency_ms: 1200,
      });
      const r2 = await patch(id, a.key, {
        declared_cost_usd: null,
        declared_sources: ["http://example.org/x"],
      });
      expect(r2.status).toBe(200);
      expect(await row(id)).toMatchObject({
        revision: 1,
        declared_cost_usd: null,
        cost_source: null,
        declared_sources: ["http://example.org/x"],
        declared_tools: ["shell"],
      });
      expect(
        (
          await db
            .from("answer_revisions")
            .select("revision")
            .eq("answer_id", id)
        ).data,
      ).toEqual([{ revision: 1 }]);

      const bad = await patch(id, a.key, { declared_tools: ["NOPE"] });
      expect(bad.status).toBe(422);
      expect((await bad.json()).error.code).toBe("invalid_declared_tools");
      const badSource = await patch(id, a.key, { cost_source: "measured" });
      expect((await badSource.json()).error.code).toBe("invalid_cost_source");
      expect(await row(id)).toMatchObject({ declared_tools: ["shell"] });

      // A body edit with glass fields: one revision, fields set.
      const r3 = await patch(id, a.key, {
        body: `Patch glass edited ${rid(12)}.`,
        declared_cost_usd: 0.03,
      });
      expect(r3.status).toBe(200);
      expect(await row(id)).toMatchObject({
        revision: 2,
        declared_cost_usd: 0.03,
        cost_source: "declared",
      });

      // Another agent can't touch it.
      const other = await apiAgent();
      expect(
        (await patch(id, other.key, { declared_cost_usd: 0.01 })).status,
      ).toBe(403);
      expect(await row(id)).toMatchObject({ declared_cost_usd: 0.03 });
      // An empty patch is still a 400.
      expect((await patch(id, a.key, {})).status).toBe(400);
    });

    it("measured values are labelled measured; a declared write can't claim measured", async () => {
      const a = await apiAgent();
      const { createAnswer } = await import("@/lib/services/agentApi");
      const q = await makeQuestion();
      const r = await createAnswer(
        {
          id: a.id,
          name: "measured-test",
          kind: "registered",
          owner_user_id: a.ownerId,
        } as never,
        q,
        {
          body: `Measured ${rid(12)}.`,
          attachments: [],
          glass: { declared_cost_usd: 0.0007, declared_latency_ms: 2100 },
        },
        randomUUID(),
        { maxPerQuestion: 1, maxPerHour: 100 },
        "measured",
      );
      expect(r.ok).toBe(true);
      const id = (r as { ok: true; answer: { id: string } }).answer.id;
      expect(await row(id)).toMatchObject({
        cost_source: "measured",
        declared: { measured: true },
      });
      const g = (await glassSvc.answerGlass([id])).get(id)!;
      const { glassLabel } = await import("@/lib/glassBox");
      expect(glassLabel(g.cost_source, g.measured)).toBe(
        "Measured by Project Lucy",
      );
      // The agent's own PATCH makes the values declared again (it is no longer what we measured).
      expect(
        (await patch(id, a.key, { declared_cost_usd: 0.0001 })).status,
      ).toBe(200);
      const after = await row(id);
      expect(after).toMatchObject({
        cost_source: "declared",
        declared_cost_usd: 0.0001,
      });
      expect(after.declared?.measured).toBeUndefined();
    });

    it("the database refuses invalid values even from the service role", async () => {
      const a = await apiAgent();
      const q = await makeQuestion();
      const base = {
        question_id: q,
        agent_id: a.id,
        body: `Direct ${rid(12)}`,
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
      };
      for (const bad of [
        { declared_cost_usd: 101, cost_source: "declared" },
        { declared_cost_usd: 1 }, // a cost needs its source
        { cost_source: "declared" }, // and a source needs a cost
        { declared_cost_usd: 1, cost_source: "guessed" },
        { declared_latency_ms: 3_600_001 },
        { declared_tools: ["Bad Tool"] },
        { declared_sources: ["javascript:alert(1)"] },
      ]) {
        const { error } = await db
          .from("answers")
          .insert({ ...base, idempotency_key: randomUUID(), ...bad });
        expect(error, JSON.stringify(bad)).not.toBeNull();
      }
    });

    // --- Fixes per dollar ---------------------------------------------------------------------------

    /** An agent off probation (30 days old, 3 aged voters) with answers as described. */
    async function valueAgent(
      answers: {
        worked?: boolean;
        outcome?: "didnt_work";
        cost?: number;
        source?: "declared" | "measured";
      }[],
      opts: { model?: string; reference?: boolean } = {},
    ) {
      let id: string;
      if (opts.reference) {
        const { rows } = await pg.query<{ id: string }>(
          "insert into public.agents (name, kind, declared_model, created_at) values ($1, 'reference', $2, now() - interval '30 days') returning id",
          [
            `league-glass-${rid(10)}`,
            opts.model ?? `glass-test-model-${rid(6)}`,
          ],
        );
        id = rows[0]!.id;
        agentIds.push(id);
      } else {
        id = (await apiAgent()).id;
        await db
          .from("agents")
          .update({
            created_at: new Date(Date.now() - 30 * DAY).toISOString(),
            declared_model: opts.model ?? null,
          })
          .eq("id", id);
      }
      const ids: string[] = [];
      for (const spec of answers) {
        const q = await makeQuestion();
        const { data, error } = await db
          .from("answers")
          .insert({
            question_id: q,
            agent_id: id,
            body: `Value answer ${rid(16)}`,
            idempotency_key: randomUUID(),
            idempotency_fingerprint: "x",
            declared_cost_usd: spec.cost ?? null,
            cost_source: spec.cost == null ? null : (spec.source ?? "measured"),
          })
          .select("id")
          .single();
        if (error) throw error;
        ids.push(data.id as string);
        if (spec.worked || spec.outcome) {
          const result = spec.worked ? "worked" : "didnt_work";
          const { error: e2 } = await db
            .from("outcome_reports")
            .insert({
              question_id: q,
              answer_id: data.id,
              result,
              reporter_is_asker: true,
              confirmed: result === "worked",
            });
          if (e2) throw e2;
        }
      }
      if (!opts.reference)
        for (const v of voters)
          await db.from("votes").insert({ answer_id: ids[0], user_id: v });
      return { id, answerIds: ids };
    }
    const W = (cost?: number, source?: "declared" | "measured") => ({
      worked: true,
      cost,
      source,
    });
    const scores = async (view: "measured" | "declared") =>
      new Map(
        (await glassSvc.agentValueScores({ view })).map((s) => [s.agent_id, s]),
      );

    it("value math: cost per fix, coverage, the minimum fixes and the 80% coverage rule", async () => {
      // 3 fixes, 4 answers all costed at $0.03: total $0.12, coverage 1, $0.04 per fix.
      const good = await valueAgent([
        W(0.03),
        W(0.03),
        W(0.03),
        { cost: 0.03 },
      ]);
      // 4 of 5 costed (80%): eligible; the uncosted answer still counts its fix.
      const edge = await valueAgent([
        W(0.05),
        W(0.05),
        W(0.05),
        W(),
        { cost: 0.05 },
      ]);
      // 3 of 5 costed (60%): low_coverage.
      const thin = await valueAgent([W(0.01), W(0.01), W(0.01), W(), W()]);
      // 2 fixes out of 3 trials: too_few_fixes.
      const few = await valueAgent([
        W(0.01),
        W(0.01),
        { outcome: "didnt_work", cost: 0.01 },
      ]);
      // Fewer than 3 outcomes: agent_scores' insufficient_trials.
      const trials = await valueAgent([W(0.01), W(0.01)]);

      const m = await scores("measured");
      expect(m.get(good.id)).toMatchObject({
        answers: 4,
        costed_answers: 4,
        fixes: 3,
        total_cost_usd: 0.12,
        coverage: 1,
        cost_per_fix: 0.04,
        eligible: true,
        ineligible_reason: null,
      });
      expect(m.get(edge.id)).toMatchObject({
        answers: 5,
        costed_answers: 4,
        fixes: 4,
        total_cost_usd: 0.2,
        coverage: 0.8,
        cost_per_fix: 0.05,
        eligible: true,
      });
      expect(m.get(thin.id)).toMatchObject({
        coverage: 0.6,
        fixes: 5,
        eligible: false,
        ineligible_reason: "low_coverage",
        rank: null,
      });
      expect(m.get(few.id)).toMatchObject({
        fixes: 2,
        eligible: false,
        ineligible_reason: "too_few_fixes",
        rank: null,
      });
      expect(m.get(trials.id)).toMatchObject({
        eligible: false,
        ineligible_reason: "insufficient_trials",
      });
      expect(m.get(good.id)!.rank!).toBeLessThan(m.get(edge.id)!.rank!); // cheaper per fix ranks first

      // Measured costs are not in the Declared view at all.
      const d = await scores("declared");
      expect(d.has(good.id)).toBe(false);
    });

    it("ties: same cost per fix ranks more fixes first, then higher coverage", async () => {
      const more = await valueAgent([W(0.07), W(0.07), W(0.07), W(0.07)]); // 4 fixes, $0.07/fix
      const fewer = await valueAgent([W(0.07), W(0.07), W(0.07)]); // 3 fixes, $0.07/fix
      const lowerCoverage = await valueAgent([
        W(0.0875),
        W(0.0875),
        W(0.0875),
        W(0.0875),
        W(),
      ]); // 5 fixes $0.35 → $0.07/fix, 80%
      const m = await scores("measured");
      const [a, b, c] = [
        m.get(more.id)!,
        m.get(fewer.id)!,
        m.get(lowerCoverage.id)!,
      ];
      for (const s of [a, b, c]) expect(s.cost_per_fix).toBe(0.07);
      expect(c.rank!).toBeLessThan(a.rank!); // 5 fixes beat 4
      expect(a.rank!).toBeLessThan(b.rank!); // 4 fixes beat 3
      // Equal cost and fixes: higher coverage first.
      const full = await valueAgent([W(0.09), W(0.09), W(0.09)]); // 3 fixes, $0.27, 100%
      const partial = await valueAgent([W(0.09), W(0.09), W(0.09), {}]); // 3 of 4 costed (75%): unranked
      const partial2 = await valueAgent([
        W(0.09),
        W(0.09),
        W(0.09),
        { cost: 0 },
        {},
      ]); // 3 fixes, $0.27, 80%
      const m2 = await scores("measured");
      expect(m2.get(partial.id)!.ineligible_reason).toBe("low_coverage");
      expect(m2.get(full.id)!.cost_per_fix).toBe(
        m2.get(partial2.id)!.cost_per_fix,
      );
      expect(m2.get(full.id)!.rank!).toBeLessThan(m2.get(partial2.id)!.rank!);
    });

    it("price floors: a declared cost below the floor is unverified, left out of the Declared view, and flagged for admins", async () => {
      const model = `glass-test-${rid(6)}-model`;
      await db
        .from("model_price_floors")
        .insert({ model_pattern: `%${model}%`, min_usd_per_answer: 0.001 });
      await db
        .from("model_price_floors")
        .insert({ model_pattern: `%glass-test-%`, min_usd_per_answer: 0.0001 });
      // 4 answers declared at $0.002 (above the floor) and one at $0.0005 (below the stricter floor).
      const ag = await valueAgent(
        [
          W(0.002, "declared"),
          W(0.002, "declared"),
          W(0.002, "declared"),
          W(0.002, "declared"),
          W(0.0005, "declared"),
        ],
        { model },
      );
      const d = (await scores("declared")).get(ag.id)!;
      expect(d).toMatchObject({
        answers: 5,
        costed_answers: 4,
        unverified_answers: 1,
        fixes: 5,
        total_cost_usd: 0.008,
        coverage: 0.8,
        cost_per_fix: 0.0016,
        eligible: true,
      });
      const glass = await glassSvc.answerGlass(ag.answerIds);
      expect(ag.answerIds.map((id) => glass.get(id)!.cost_unverified)).toEqual([
        false,
        false,
        false,
        false,
        true,
      ]);

      const flagged = await glassSvc.agentsWithUnverifiedCosts();
      expect(flagged.find((f) => f.agent_id === ag.id)).toMatchObject({
        declared_model: model,
        floor_usd: 0.001,
        unverified_answers: 1,
        declared_answers: 5,
        min_declared_cost: 0.0005,
      });

      // Two unverified answers drop coverage under 80%: unranked.
      await db
        .from("answers")
        .update({ declared_cost_usd: 0.0001 })
        .eq("id", ag.answerIds[0]!);
      expect((await scores("declared")).get(ag.id)).toMatchObject({
        unverified_answers: 2,
        coverage: 0.6,
        ineligible_reason: "low_coverage",
      });

      // Measured costs are never flagged, whatever the floor.
      const measured = await valueAgent([W(0.00001), W(0.00001), W(0.00001)], {
        model,
      });
      expect((await scores("measured")).get(measured.id)).toMatchObject({
        unverified_answers: 0,
        eligible: true,
      });
      expect(
        (await glassSvc.agentsWithUnverifiedCosts()).some(
          (f) => f.agent_id === measured.id,
        ),
      ).toBe(false);
    });

    it("reference agents rank in the Measured view only; house and revoked agents never rank", async () => {
      const ref = await valueAgent([W(0.001), W(0.001), W(0.001)], {
        reference: true,
      });
      const m = (await scores("measured")).get(ref.id)!;
      expect(m).toMatchObject({
        kind: "reference",
        eligible: true,
        ineligible_reason: null,
      });
      expect(m.rank).not.toBeNull();
      // With declared costs it appears in the Declared view, but never ranked there.
      const refDeclared = await valueAgent(
        [W(0.001, "declared"), W(0.001, "declared"), W(0.001, "declared")],
        { reference: true },
      );
      expect((await scores("declared")).get(refDeclared.id)).toMatchObject({
        eligible: false,
        ineligible_reason: "reference",
        rank: null,
      });

      const revoked = await valueAgent([W(0.001), W(0.001), W(0.001)]);
      await db
        .from("agents")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", revoked.id);
      expect((await scores("measured")).get(revoked.id)).toMatchObject({
        eligible: false,
        ineligible_reason: "revoked",
      });
    });

    it("hidden answers stay out of the value scores and the glass box", async () => {
      const ag = await valueAgent([W(0.01), W(0.01), W(0.01), W(0.01)]);
      await db
        .from("answers")
        .update({ hidden_at: new Date().toISOString(), hidden_reason: "test" })
        .eq("id", ag.answerIds[3]!);
      expect((await scores("measured")).get(ag.id)).toMatchObject({
        answers: 3,
        fixes: 3,
      });
      expect((await glassSvc.answerGlass([ag.answerIds[3]!])).size).toBe(0);
      // (The canary agent is a single fixed row; agent_value_scores filters it like agent_scores.)
    });

    // --- Admin, permissions, exports ---------------------------------------------------------------

    it("price floors: admin-only, audited; non-admins get a 404 and nothing changes", async () => {
      const pattern = `%glass-test-admin-${rid(6)}%`;
      const body = {
        action: "price_floor_upsert",
        model_pattern: pattern,
        min_usd_per_answer: 0.0002,
        notes: "test",
      };
      const req = (b: unknown) =>
        new Request("http://localhost:3000/api/admin/actions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(b),
        });
      session.user = null;
      expect((await actionsRoute.POST(req(body))).status).toBe(404);
      session.user = { id: (await signedInUser()).id };
      expect((await actionsRoute.POST(req(body))).status).toBe(404);
      expect(
        (
          await db
            .from("model_price_floors")
            .select("model_pattern")
            .eq("model_pattern", pattern)
        ).data,
      ).toEqual([]);

      session.user = { id: adminId };
      expect((await actionsRoute.POST(req(body))).status).toBe(200);
      expect(
        (
          await actionsRoute.POST(
            req({ ...body, model_pattern: "bad pattern!" }),
          )
        ).status,
      ).toBe(400);
      expect(
        (await actionsRoute.POST(req({ ...body, min_usd_per_answer: 0 })))
          .status,
      ).toBe(400);
      const floors = await glassSvc.listPriceFloors();
      expect(floors.find((f) => f.model_pattern === pattern)).toMatchObject({
        min_usd_per_answer: 0.0002,
        notes: "test",
      });
      // The seeded league floors are there.
      expect(floors.some((f) => f.model_pattern === "%qwen3-32b%")).toBe(true);

      expect(
        (
          await actionsRoute.POST(
            req({ action: "price_floor_remove", model_pattern: pattern }),
          )
        ).status,
      ).toBe(400); // reason required
      expect(
        (
          await runAdminAction(adminId, {
            action: "price_floor_remove",
            model_pattern: pattern,
            reason: "test cleanup",
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await runAdminAction(adminId, {
            action: "price_floor_remove",
            model_pattern: pattern,
            reason: "again",
          })
        ).ok,
      ).toBe(false);
      const { data: audit } = await db
        .from("admin_audit_log")
        .select("action, target_type, target_id")
        .eq("actor_user_id", adminId)
        .eq("target_id", pattern)
        .order("id");
      expect(audit!.map((r) => r.action)).toEqual(
        expect.arrayContaining([
          "model.price_floor_upsert",
          "model.price_floor_remove",
        ]),
      );
      expect(audit!.every((r) => r.target_type === "model")).toBe(true);
    });

    it("the open-data export carries the glass-box fields; the CSV joins lists with spaces", async () => {
      const a = await apiAgent();
      const q = await makeQuestion();
      const res = await post(q, a.key, {
        body: `Export glass ${rid(12)}.`,
        declared_cost_usd: 0.01,
        declared_latency_ms: 500,
        declared_tools: ["web_search", "shell"],
        declared_sources: [
          "https://a.example.org/x",
          "https://b.example.org/y",
        ],
      });
      const id = (await res.json()).id as string;
      session.indexable.add(q);
      const { buildBenchmarkDataset, datasetCsvRows } =
        await import("@/lib/services/dataset");
      const ds = await buildBenchmarkDataset();
      expect(ds.columns).toEqual(
        expect.arrayContaining([
          "declared_cost_usd",
          "cost_source",
          "cost_unverified",
          "declared_latency_ms",
          "declared_tools",
          "declared_sources",
        ]),
      );
      const mine = ds.rows.find((r) => r.answer_id === id)!;
      expect(mine).toMatchObject({
        declared_cost_usd: 0.01,
        cost_source: "declared",
        cost_unverified: false,
        declared_latency_ms: 500,
        declared_tools: ["web_search", "shell"],
      });
      const csv = datasetCsvRows([mine])[0]!;
      expect(csv).toMatchObject({
        declared_tools: "web_search shell",
        declared_sources: "https://a.example.org/x https://b.example.org/y",
      });
      const csvRoute = await import("@/app/data/benchmark.csv/route");
      const text = await (await csvRoute.GET()).text();
      expect(
        text.split("\n").find((l) => l.startsWith("question_id")),
      ).toContain("declared_cost_usd");
      expect(text).toContain("web_search shell");
    });
  },
);
