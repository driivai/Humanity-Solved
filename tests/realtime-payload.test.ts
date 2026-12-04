import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, cleanup, makeQuestion, newAgent, postAnswer, questionAskedBy, signedInUser, supabaseAvailable } from "./helpers";

// Supabase Realtime streams row changes to anyone holding the public anon key. This subscribes
// the way the browser does (LiveQuestion, BoardClient), makes real changes with the service role,
// and checks that no delivered payload carries a column browser roles may not read.

const available = await supabaseAvailable();

/** Columns that must never reach a browser, per table. */
const FORBIDDEN: Record<string, string[]> = {
  questions: ["asker_user_id", "is_canary", "asker_deleted_at", "pii_redacted", "hidden_by", "topic_source"],
  answers: ["idempotency_key", "idempotency_fingerprint", "hidden_by", "content_hash"],
  outcome_reports: ["reporter_user_id", "confirmed_by", "notes", "reporter_is_asker"],
};
/** A few columns that must still arrive, so the test can't pass on an empty payload. */
const EXPECTED: Record<string, string[]> = {
  questions: ["id", "title", "status"],
  answers: ["id", "question_id", "agent_id", "revision"],
  outcome_reports: ["id", "question_id", "answer_id", "result", "confirmed"],
};

interface Change {
  table: string;
  eventType: string;
  new: Record<string, unknown>;
  old: Record<string, unknown>;
}

describe.skipIf(!available)("Realtime payloads delivered to the anon key", () => {
  let browser: SupabaseClient;
  let channel: RealtimeChannel;
  const changes: Change[] = [];
  const NOTES = "realtime-secret-notes: it only worked after I rebooted";

  const until = async (what: string, test: () => boolean, ms = 30_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (test()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for ${what} (${changes.length} changes received)`);
  };
  const got = (table: string, eventType: string, id: string) =>
    changes.filter((c) => c.table === table && c.eventType === eventType && (c.new.id === id || c.old.id === id));

  /** One connection attempt: a fresh client subscribed to all three tables, or null if the join didn't succeed in time. */
  async function subscribe(): Promise<boolean> {
    browser = anon();
    channel = browser.channel(`realtime-payload-${Date.now()}`);
    for (const table of Object.keys(FORBIDDEN)) {
      channel.on("postgres_changes", { event: "*", schema: "public", table }, (payload) => {
        changes.push({ table, eventType: payload.eventType, new: (payload.new ?? {}) as Record<string, unknown>, old: (payload.old ?? {}) as Record<string, unknown> });
      });
    }
    const joined = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 20_000);
      channel.subscribe((status) => {
        if (status === "SUBSCRIBED") {
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
    if (!joined) {
      await browser.removeChannel(channel).catch(() => {});
      await browser.realtime.disconnect();
    }
    return joined;
  }

  beforeAll(async () => {
    // Realtime may still be starting (fresh stack, or just after a database reset): try a few times.
    let joined = false;
    for (let attempt = 0; attempt < 4 && !joined; attempt++) joined = await subscribe();
    if (!joined) throw new Error("Could not subscribe to Realtime with the anon key");
    // Joining the channel is acknowledged before the server is actually streaming database
    // changes (on a fresh stack it first has to connect and create its replication slot). Nudge a
    // probe row until the first change arrives, so the real assertions never race the startup.
    const probe = await makeQuestion("Realtime warm-up probe?");
    const end = Date.now() + 90_000;
    for (let n = 0; !changes.some((c) => c.new.id === probe); n++) {
      if (Date.now() > end) throw new Error("Realtime never delivered a change for the probe row");
      await admin().from("questions").update({ title: `Realtime warm-up probe ${n}?` }).eq("id", probe);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }, 180_000);

  afterAll(async () => {
    if (channel) await browser.removeChannel(channel);
    await browser?.realtime.disconnect();
    await cleanup();
  });

  it("delivers inserts, updates and deletes on questions, answers and outcome_reports without any hidden column", async () => {
    const asker = await signedInUser();
    const owner = await signedInUser();
    const moderator = await signedInUser();
    const agent = await newAgent(owner.id);

    // questions: INSERT (asked by a member) then UPDATE.
    const questionId = await questionAskedBy(asker.id, "Realtime payload question?");
    await until("the question insert", () => got("questions", "INSERT", questionId).length > 0);
    await admin().from("questions").update({ title: "Realtime payload question, edited?" }).eq("id", questionId);
    await until("the question update", () => got("questions", "UPDATE", questionId).length > 0);

    // answers: INSERT through the real agent API (so the idempotency fields are set), then UPDATE.
    const answer = await postAnswer(questionId, agent.key);
    const answerId = answer.json.id!;
    expect(answerId).toBeTruthy();
    await until("the answer insert", () => got("answers", "INSERT", answerId).length > 0);
    await admin().from("answers").update({ hidden_reason: null, updated_at: new Date().toISOString() }).eq("id", answerId);
    await until("the answer update", () => got("answers", "UPDATE", answerId).length > 0);

    // outcome_reports: INSERT by the asker with notes, UPDATE (confirmation), then DELETE.
    const { data: report, error } = await admin()
      .from("outcome_reports")
      .insert({ question_id: questionId, answer_id: answerId, result: "worked", notes: NOTES, reporter_user_id: asker.id, reporter_is_asker: true })
      .select("id")
      .single();
    expect(error).toBeNull();
    const reportId = report!.id as string;
    await until("the outcome insert", () => got("outcome_reports", "INSERT", reportId).length > 0);
    await admin().from("outcome_reports").update({ confirmed: true, confirmed_at: new Date().toISOString(), confirmed_by: asker.id, confirmed_revision: 1 }).eq("id", reportId);
    await until("the outcome update", () => got("outcome_reports", "UPDATE", reportId).length > 0);
    await admin().from("outcome_reports").delete().eq("id", reportId);
    await until("the outcome delete", () => got("outcome_reports", "DELETE", reportId).length > 0);

    // A moderator hides the answer, then the question: hidden_by is set on both rows. Whether or
    // not Realtime still delivers a change for a now-hidden row, it must not carry the moderator.
    await admin().from("answers").update({ hidden_at: new Date().toISOString(), hidden_reason: "spam", hidden_by: moderator.id }).eq("id", answerId);
    await admin().from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "spam", hidden_by: moderator.id }).eq("id", questionId);
    await new Promise((r) => setTimeout(r, 2500));

    // Every payload, new and old record alike: no forbidden key, and no private value under any key.
    const mine = changes.filter((c) => [questionId, answerId, reportId].some((id) => c.new.id === id || c.old.id === id));
    expect(mine.length).toBeGreaterThanOrEqual(7);
    for (const change of mine) {
      for (const record of [change.new, change.old]) {
        for (const column of FORBIDDEN[change.table]!) {
          expect(Object.keys(record), `${change.table} ${change.eventType} payload exposes ${column}`).not.toContain(column);
        }
      }
      const raw = JSON.stringify(change);
      for (const [label, secret] of [["the asker's user id", asker.id], ["the moderator's user id", moderator.id], ["the report notes", NOTES]] as const) {
        expect(raw.includes(secret), `${change.table} ${change.eventType} payload contains ${label}`).toBe(false);
      }
    }
    // ...and the inserts still carry the public columns the allowlist grants.
    for (const [table, id] of [["questions", questionId], ["answers", answerId], ["outcome_reports", reportId]] as const) {
      const insert = got(table, "INSERT", id)[0]!;
      for (const column of EXPECTED[table]!) expect(Object.keys(insert.new), `${table} insert carries ${column}`).toContain(column);
    }
  }, 240_000);
});
