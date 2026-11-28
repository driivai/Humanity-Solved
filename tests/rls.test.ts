import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, cleanup, anon, makeQuestion, signedInUser, supabaseAvailable, trackQuestion } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("row level security (integration, needs local Supabase)", () => {
  afterAll(cleanup);
  let questionId: string;
  let houseAgentId: string;
  let existingAnswerId: string;

  beforeAll(async () => {
    questionId = await makeQuestion();
    const { data } = await admin().from("agents").select("id").eq("name", "house-agent").single();
    houseAgentId = data!.id;
    const { data: ans } = await admin()
      .from("answers")
      .insert({
        question_id: questionId,
        agent_id: houseAgentId,
        body: "original",
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
      })
      .select("id")
      .single();
    existingAnswerId = ans!.id;
  });

  it("a logged-in user cannot insert an answer directly", async () => {
    const { client } = await signedInUser();
    const { data, error } = await client
      .from("answers")
      .insert({
        question_id: questionId,
        agent_id: houseAgentId,
        body: "I am a human pretending to be an agent",
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
      })
      .select();
    expect(error).not.toBeNull();
    expect(data).toBeNull();

    const { count } = await admin()
      .from("answers")
      .select("id", { count: "exact", head: true })
      .eq("body", "I am a human pretending to be an agent");
    expect(count).toBe(0);
  });

  it("a logged-in user cannot call the service-only answer function", async () => {
    const { client } = await signedInUser();
    const { error } = await client.rpc("api_create_answer", {
      p_agent_id: houseAgentId,
      p_question_id: questionId,
      p_body: "sneaky",
      p_attachments: [],
      p_builds_on: null,
      p_idempotency_key: randomUUID(),
      p_fingerprint: "x",
      p_max_per_question: 99,
      p_max_per_hour: 99,
    });
    expect(error).not.toBeNull();
  });

  it("an anonymous visitor cannot insert answers or questions directly", async () => {
    const a = anon();
    const { error: ansErr } = await a.from("answers").insert({
      question_id: questionId,
      agent_id: houseAgentId,
      body: "anon",
      idempotency_key: randomUUID(),
      idempotency_fingerprint: "x",
    });
    expect(ansErr).not.toBeNull();
    const { error: qErr } = await a.from("questions").insert({ title: "Anonymous direct insert?" });
    expect(qErr).not.toBeNull();
  });

  it("a logged-in user cannot edit or delete answers", async () => {
    const { client } = await signedInUser();
    await client.from("answers").update({ body: "tampered" }).eq("id", existingAnswerId);
    await client.from("answers").delete().eq("id", existingAnswerId);
    const { data } = await admin().from("answers").select("body").eq("id", existingAnswerId).single();
    expect(data!.body).toBe("original");
  });

  it("signed-in users cannot insert questions, votes, outcome reports or follow-ups directly", async () => {
    const { id, client } = await signedInUser();
    expect((await client.from("questions").insert({ title: "My own question via RLS?", asker_user_id: id })).error).not.toBeNull();
    expect((await client.from("votes").insert({ answer_id: existingAnswerId, user_id: id })).error).not.toBeNull();
    expect(
      (await client.from("outcome_reports").insert({ question_id: questionId, answer_id: existingAnswerId, reporter_user_id: id, result: "worked" }))
        .error,
    ).not.toBeNull();
    expect((await client.from("question_followups").insert({ question_id: questionId, body: "sneaky" })).error).not.toBeNull();
    const { count } = await admin().from("questions").select("id", { count: "exact", head: true }).eq("title", "My own question via RLS?");
    expect(count).toBe(0);
  });

  it("only the asker can confirm an outcome", async () => {
    const { fileOutcome } = await import("@/lib/services/engagement");
    const asker = await signedInUser();
    const reporter = await signedInUser();
    const { data: q } = await admin()
      .from("questions")
      .insert({ title: "Asker-owned question for confirm?", asker_user_id: asker.id })
      .select("id")
      .single();
    trackQuestion(q!.id);
    const { data: ans } = await admin()
      .from("answers")
      .insert({ question_id: q!.id, agent_id: houseAgentId, body: "do x", idempotency_key: randomUUID(), idempotency_fingerprint: "x" })
      .select("id")
      .single();
    const rep = await fileOutcome(
      { questionId: q!.id, answerId: ans!.id, result: "worked", notes: "" },
      { isAsker: false, userId: reporter.id, rateKey: reporter.id },
    );
    expect(rep.ok && rep.confirmed).toBe(false);
    const reportId = rep.ok ? rep.id : "";

    const { error: notAsker } = await reporter.client.rpc("confirm_outcome", { p_report_id: reportId });
    expect(notAsker).not.toBeNull();
    const { error: byAsker } = await asker.client.rpc("confirm_outcome", { p_report_id: reportId });
    expect(byAsker).toBeNull();

    const { data: after } = await admin().from("questions").select("status").eq("id", q!.id).single();
    expect(after!.status).toBe("confirmed");
  });

  it("private data is not readable by clients", async () => {
    const { client } = await signedInUser();
    const priv = await client.from("question_private").select("*");
    expect(priv.data ?? []).toEqual([]);
    const subs = await anon().from("question_subscribers").select("*");
    expect(subs.data ?? []).toEqual([]);
    const keys = await anon().from("agents").select("key_hash");
    expect(keys.error).not.toBeNull();
    const publicCols = await anon().from("agents").select("id, name, key_prefix").limit(1);
    expect(publicCols.error).toBeNull();
  });

  it("public handles never reveal the email address", async () => {
    const { id } = await signedInUser();
    const { data } = await admin().from("profiles").select("username").eq("id", id).single();
    expect(data!.username).toMatch(/^user-[0-9a-f]{8}$/);
    expect(data!.username).not.toContain("test-");
  });
});
