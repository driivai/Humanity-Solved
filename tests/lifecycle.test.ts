import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, makeQuestion, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("question status lifecycle (integration, needs local Supabase)", () => {
  afterAll(cleanup);

  it("moves queued -> working -> answered -> confirmed", async () => {
    const db = admin();
    const status = async (id: string) => (await db.from("questions").select("status").eq("id", id).single()).data!.status;
    const { data: house } = await db.from("agents").select("id").eq("name", "house-agent").single();
    const q = await makeQuestion();
    expect(await status(q)).toBe("queued");

    await db.from("agent_claims").insert({ question_id: q, agent_id: house!.id });
    expect(await status(q)).toBe("working");

    const { data: ans } = await db
      .from("answers")
      .insert({ question_id: q, agent_id: house!.id, body: "x", idempotency_key: randomUUID(), idempotency_fingerprint: "f" })
      .select("id")
      .single();
    expect(await status(q)).toBe("answered");

    // An unconfirmed report, or a confirmed "partly", does not mark the question solved.
    const { data: rep } = await db
      .from("outcome_reports")
      .insert({ question_id: q, answer_id: ans!.id, result: "worked" })
      .select("id")
      .single();
    expect(await status(q)).toBe("answered");
    await db.from("outcome_reports").insert({ question_id: q, answer_id: ans!.id, result: "partly", confirmed: true });
    expect(await status(q)).toBe("answered");

    await db.from("outcome_reports").update({ confirmed: true }).eq("id", rep!.id);
    expect(await status(q)).toBe("confirmed");

    const { data: events } = await db.from("agent_events").select("kind").eq("question_id", q).order("id");
    expect(events!.map((e) => e.kind)).toEqual(["claimed", "answered", "confirmed", "confirmed"]); // partly + worked
  });

  it("refuses to confirm a didn't-work report", async () => {
    const db = admin();
    const { data: house } = await db.from("agents").select("id").eq("name", "house-agent").single();
    const q = await makeQuestion();
    const { data: ans } = await db
      .from("answers")
      .insert({ question_id: q, agent_id: house!.id, body: "x", idempotency_key: randomUUID(), idempotency_fingerprint: "f" })
      .select("id")
      .single();
    const { error } = await db.from("outcome_reports").insert({ question_id: q, answer_id: ans!.id, result: "didnt_work", confirmed: true });
    expect(error).not.toBeNull();
  });
});
