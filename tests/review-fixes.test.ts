import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("review fixes (integration, needs local Supabase)", async () => {
  afterAll(cleanup);
  const { changeHandle } = await import("@/lib/services/profile");
  const { castVote, removeVote, fileOutcome } = await import("@/lib/services/engagement");
  const handleOf = async (id: string) => (await admin().from("profiles").select("username").eq("id", id).single()).data!.username as string;

  describe("handles", () => {
    it("an email sign-up that sets user_name metadata still gets a random handle", async () => {
      const u = await signedInUser({ userMetadata: { user_name: "admin", preferred_username: "house-agent" } });
      expect(await handleOf(u.id)).toMatch(/^user-[0-9a-f]{8}$/);
    });

    it("a GitHub sign-in keeps its GitHub username (trigger reads app_metadata at insert)", async () => {
      // Real GitHub OAuth sign-ups have raw_app_meta_data.provider = 'github' at insert time.
      // The admin API writes app_metadata after the insert, so test the trigger with SQL directly.
      const dbUrl = process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
      const { Client } = await import("pg");
      const pg = new Client({ connectionString: dbUrl });
      await pg.connect();
      const id = randomUUID();
      const gh = `octo${randomUUID().slice(0, 6)}`;
      const spoofId = randomUUID();
      try {
        await pg.query(
          `insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
           values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, $4, now(), now()),
                  ($5, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $6, $7, $8, now(), now())`,
          [
            id, `${gh}@example.org`, { provider: "github", providers: ["github"] }, { user_name: gh },
            spoofId, `spoof-${gh}@example.org`, { provider: "email", providers: ["email"] }, { user_name: "admin" },
          ],
        );
        expect(await handleOf(id)).toBe(gh);
        expect(await handleOf(spoofId)).toMatch(/^user-[0-9a-f]{8}$/);
      } finally {
        await pg.query("delete from auth.users where id = any($1)", [[id, spoofId]]);
        await pg.end();
      }
    });

    it("a user cannot rename themselves through the Supabase client", async () => {
      const u = await signedInUser();
      const before = await handleOf(u.id);
      await u.client.from("profiles").update({ username: "admin" }).eq("id", u.id);
      expect(await handleOf(u.id)).toBe(before);
    });

    it("refuses reserved words, agent names and taken handles (case-insensitive)", async () => {
      const u = await signedInUser();
      for (const bad of ["admin", "Moderator", "house-agent", "anthropic", "support", "sample-planner"]) {
        const r = await changeHandle(u.id, bad);
        expect(r.ok, bad).toBe(false);
      }
      expect((await changeHandle(u.id, "no spaces allowed")).ok).toBe(false);

      const other = await signedInUser();
      const name = `taken_${randomUUID().slice(0, 6)}`; // the signup format: [a-z0-9_]
      expect((await changeHandle(other.id, name)).ok).toBe(true);
      const dup = await changeHandle(u.id, name.toUpperCase());
      expect(dup.ok).toBe(false);
      expect(!dup.ok && dup.code).toBe("handle_taken");
    });

    it("allows one rename per 30 days", async () => {
      const u = await signedInUser();
      const first = await changeHandle(u.id, `first_${randomUUID().slice(0, 6)}`);
      expect(first.ok).toBe(true);
      const second = await changeHandle(u.id, `second_${randomUUID().slice(0, 6)}`);
      expect(second.ok).toBe(false);
      expect(!second.ok && second.status).toBe(429);
      expect(!second.ok && second.retryAfter).toBeGreaterThan(29 * 86400);
    });
  });

  describe("votes and outcome reports go through the server", () => {
    async function answerOn(q: string) {
      const { data: house } = await admin().from("agents").select("id").eq("name", "house-agent").single();
      const { data } = await admin()
        .from("answers")
        .insert({ question_id: q, agent_id: house!.id, body: "x", idempotency_key: randomUUID(), idempotency_fingerprint: "f" })
        .select("id")
        .single();
      return data!.id as string;
    }

    it("votes are owned by the caller, idempotent, and rate limited", async () => {
      const u = await signedInUser();
      const a = await answerOn(await makeQuestion());
      expect(await castVote(u.id, a)).toEqual({ ok: true, votes: 1 });
      expect(await castVote(u.id, a)).toEqual({ ok: true, votes: 1 });
      expect(await removeVote(u.id, a)).toEqual({ ok: true, votes: 0 });

      const prev = process.env.RATE_LIMIT_VOTES_PER_HOUR;
      process.env.RATE_LIMIT_VOTES_PER_HOUR = "4"; // 3 already used above (vote, vote, unvote share the bucket)
      try {
        expect((await castVote(u.id, a)).ok).toBe(true);
        const r = await castVote(u.id, a);
        expect(r.ok).toBe(false);
        expect(!r.ok && r.status).toBe(429);
      } finally {
        process.env.RATE_LIMIT_VOTES_PER_HOUR = prev;
      }
    });

    it("non-asker reports are never confirmed; asker worked reports are", async () => {
      const q = await makeQuestion();
      const a = await answerOn(q);
      const u = await signedInUser();
      const r1 = await fileOutcome({ questionId: q, answerId: a, result: "worked", notes: "" }, { isAsker: false, userId: u.id, rateKey: u.id });
      expect(r1.ok && r1.confirmed).toBe(false);
      const r2 = await fileOutcome({ questionId: q, answerId: a, result: "worked", notes: "" }, { isAsker: true, userId: null, rateKey: "iphash" });
      expect(r2.ok && r2.confirmed).toBe(true);
      const anon = await fileOutcome({ questionId: q, answerId: a, result: "worked", notes: "" }, { isAsker: false, userId: null, rateKey: "x" });
      expect(!anon.ok && anon.status).toBe(401);
      const wrongQ = await fileOutcome(
        { questionId: await makeQuestion(), answerId: a, result: "worked", notes: "" },
        { isAsker: false, userId: u.id, rateKey: u.id },
      );
      expect(!wrongQ.ok && wrongQ.code).toBe("invalid_answer");
    });

    it("rate limits outcome reports per user", async () => {
      const q = await makeQuestion();
      const a = await answerOn(q);
      const u = await signedInUser();
      const prev = process.env.RATE_LIMIT_OUTCOMES_PER_HOUR;
      process.env.RATE_LIMIT_OUTCOMES_PER_HOUR = "2";
      try {
        for (let i = 0; i < 2; i++) {
          expect((await fileOutcome({ questionId: q, answerId: a, result: "partly", notes: "" }, { isAsker: false, userId: u.id, rateKey: u.id })).ok).toBe(true);
        }
        const r = await fileOutcome({ questionId: q, answerId: a, result: "partly", notes: "" }, { isAsker: false, userId: u.id, rateKey: u.id });
        expect(!r.ok && r.status).toBe(429);
      } finally {
        process.env.RATE_LIMIT_OUTCOMES_PER_HOUR = prev;
      }
    });
  });

  it("cleanup_rate_events removes rows older than 24h", async () => {
    const db = admin();
    const key = `cleanup-${randomUUID()}`;
    await db.from("rate_events").insert([
      { bucket: "test", key, created_at: new Date(Date.now() - 25 * 3600_000).toISOString() },
      { bucket: "test", key, created_at: new Date().toISOString() },
    ]);
    const { data: removed } = await db.rpc("cleanup_rate_events", { p_older_than_hours: 24 });
    expect(removed).toBeGreaterThanOrEqual(1);
    const { count } = await db.from("rate_events").select("id", { count: "exact", head: true }).eq("key", key);
    expect(count).toBe(1);
    await db.from("rate_events").delete().eq("key", key);
  });
});
