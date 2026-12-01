import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { challengeBounds, currentChallengeWeek } from "@/lib/challengeDates";
import {
  closeChallenge, createChallenge, getChallengeByWeek, getCurrentChallenge, listPublicChallenges,
  publishChallenge, searchChallengeQuestions, updateChallenge,
} from "@/lib/services/challenges";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();
const DAY_MS = 24 * 60 * 60 * 1000;

function weekOffset(weeks: number): string {
  return new Date(Date.parse(currentChallengeWeek()) + weeks * 7 * DAY_MS).toISOString().slice(0, 10);
}

function postgres(): Client {
  return new Client({ connectionString: process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
}

describe.skipIf(!available)("weekly challenges (integration, needs local Supabase)", () => {
  afterAll(cleanup);

  it("keeps drafts private, checks public open picks, and serves ordered visible questions on the scheduled week", async () => {
    const week = weekOffset(61);
    const title = `Challenge fixtures ${randomUUID()}`;
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(await makeQuestion(`${title} Question ${i + 1}?`));
    const draft = await createChallenge({ week_start: week, title, question_ids: [ids[0]!] });
    expect(draft).toMatchObject({ ok: true, data: { week_start: week, status: "draft" } });
    if (!draft.ok) throw new Error(draft.message);
    const id = draft.data.challenge_id;
    const sql = postgres();
    await sql.connect();
    try {
      const start = new Date(challengeBounds(week).starts_at);
      expect(await getChallengeByWeek(week)).toBeNull();
      expect(await getCurrentChallenge(start)).toBeNull();
      expect((await listPublicChallenges()).some((row) => row.id === id)).toBe(false);
      expect(await publishChallenge(id)).toMatchObject({ ok: false, status: 422 });
      expect(await updateChallenge({ challenge_id: id, title, question_ids: [ids[0]!, ids[0]!] }))
        .toMatchObject({ ok: false, status: 422 });
      const chosen = [ids[2]!, ids[0]!, ids[1]!];
      expect(await updateChallenge({ challenge_id: id, title, question_ids: chosen })).toMatchObject({ ok: true });
      expect(await publishChallenge(id)).toMatchObject({ ok: true, data: { status: "live" } });
      expect(await closeChallenge(id)).toMatchObject({ ok: false, status: 409 });
      expect(await getCurrentChallenge(new Date(start.getTime() - 1))).toBeNull();
      expect((await getCurrentChallenge(start))?.questions.map(({ id: question }) => question)).toEqual(chosen);
      expect((await admin().from("questions").update({ hidden_at: new Date().toISOString() }).eq("id", ids[0]!)).error).toBeNull();
      expect((await getCurrentChallenge(start))?.questions.map(({ id: question }) => question)).toEqual([ids[2], ids[1]]);
      expect((await searchChallengeQuestions(title)).map(({ id: question }) => question)).not.toContain(ids[0]);
      expect(await getCurrentChallenge(new Date(challengeBounds(week).ends_at))).toBeNull();
    } finally {
      await sql.query("delete from public.challenges where id = $1", [id]);
      await sql.end();
    }
  });

  it("observes the judging deadline across DST, then judges by best result, confirmations, counted votes and stable tie-breaks", async () => {
    const sql = postgres();
    await sql.connect();
    const [firstOwner, secondOwner, voter, voter2, voter3, youngVoter, suspendedVoter, disposableVoter] =
      await Promise.all(Array.from({ length: 8 }, () => signedInUser()));
    await sql.query("begin");
    try {
      const phase = async (instant: string) =>
        (await sql.query<{ phase: string }>("select phase from public.challenge_window('2026-03-02', $1)", [instant])).rows[0]!.phase;
      expect(await phase("2026-03-09T03:59:59.999Z")).toBe("live");
      expect(await phase("2026-03-09T04:00:00.000Z")).toBe("judging");
      expect(await phase("2026-03-12T03:59:59.999Z")).toBe("judging");
      expect(await phase("2026-03-12T04:00:00.000Z")).toBe("closed");

      const week = weekOffset(-61);
      const bounds = challengeBounds(week);
      const duringWeek = new Date(Date.parse(bounds.starts_at) + DAY_MS).toISOString();
      const laterInWeek = new Date(Date.parse(bounds.starts_at) + 2 * DAY_MS).toISOString();
      const duringJudging = new Date(Date.parse(bounds.ends_at) + DAY_MS).toISOString();
      const afterJudging = bounds.judging_ends_at;
      const id = (await sql.query<{ id: string }>(
        "insert into public.challenges (week_start, title, status) values ($1, 'Historic challenge fixtures', 'live') returning id",
        [week],
      )).rows[0]!.id;
      // Counted votes follow the benchmark's voter rules, so voter accounts must be old enough
      // when they vote: backdate them. The three rule-breakers are set up below.
      await sql.query("update auth.users set created_at = '2020-01-01' where id = any($1)", [
        [firstOwner.id, secondOwner.id, voter.id, voter2.id, voter3.id, suspendedVoter.id, disposableVoter.id],
      ]);
      // Account 1 day old when it votes (minimum 7).
      await sql.query("update auth.users set created_at = $2 where id = $1", [youngVoter.id, new Date(Date.parse(duringJudging) - DAY_MS).toISOString()]);
      await sql.query("insert into public.user_suspensions (user_id, reason) values ($1, 'challenge fixture')", [suspendedVoter.id]);
      await sql.query("update auth.users set email = $2 where id = $1", [disposableVoter.id, `${randomUUID()}@mail.disposable-fixture.test`]);
      const questions: string[] = [];
      for (let index = 0; index < 5; index++) {
        const questionId = (await sql.query<{ id: string }>(
          "insert into public.questions (title) values ($1) returning id", [`Historical challenge question ${index + 1}?`],
        )).rows[0]!.id;
        questions.push(questionId);
        await sql.query("insert into public.challenge_questions values ($1,$2,$3)", [id, questionId, index + 1]);
      }
      async function makeAgent(owner: string): Promise<string> {
        return (await sql.query<{ id: string }>(
          "insert into public.agents (name,owner_user_id) values ($1,$2) returning id",
          [`challenge-${randomUUID().slice(0, 8)}`, owner],
        )).rows[0]!.id;
      }
      const firstAgent = await makeAgent(firstOwner.id);
      const secondAgent = await makeAgent(secondOwner.id);
      async function answer(question: string, agent: string, instant = duringWeek): Promise<string> {
        const key = randomUUID();
        return (await sql.query<{ id: string }>(
          `insert into public.answers (question_id, agent_id, body, idempotency_key, idempotency_fingerprint, created_at)
           values ($1,$2,$3,$3,$3,$4) returning id`, [question, agent, key, instant],
        )).rows[0]!.id;
      }
      async function confirm(
        question: string, answerId: string, result: "worked" | "partly", instant = duringJudging, ownerConflict = false, voided = false,
      ): Promise<void> {
        const outcomeId = (await sql.query<{ id: string }>(
          "insert into public.outcome_reports (question_id, answer_id, result, confirmed) values ($1,$2,$3,true) returning id",
          [question, answerId, result],
        )).rows[0]!.id;
        await sql.query("update public.outcome_reports set confirmed_at = $2, owner_conflict = $3, voided_at = $4 where id = $1", [
          outcomeId, instant, ownerConflict, voided ? duringJudging : null,
        ]);
      }
      const vote = (answerId: string, userId: string, instant = duringJudging) => sql.query(
        "insert into public.votes (answer_id, user_id, created_at) values ($1,$2,$3)", [answerId, userId, instant],
      );
      const [outcomesQuestion, votesQuestion, earliestQuestion, emptyQuestion, lateAnswerQuestion] =
        questions as [string, string, string, string, string];
      const extraVotes = await answer(outcomesQuestion, firstAgent);
      const extraOutcome = await answer(outcomesQuestion, secondAgent, laterInWeek);
      await confirm(outcomesQuestion, extraVotes, "worked");
      await confirm(outcomesQuestion, extraVotes, "worked");
      await vote(extraVotes, secondOwner.id);
      await vote(extraVotes, voter.id);
      await confirm(outcomesQuestion, extraOutcome, "worked");
      await confirm(outcomesQuestion, extraOutcome, "partly");
      // Voided rows are ignored. Counted, this voided confirmation (3 > 2) or these voided votes
      // (3 > 2) would each hand the question to extraOutcome.
      await confirm(outcomesQuestion, extraOutcome, "worked", duringJudging, false, true);
      for (const user of [voter.id, voter2.id, voter3.id]) {
        await vote(extraOutcome, user);
        await sql.query("update public.votes set voided_at = $3 where answer_id = $1 and user_id = $2", [extraOutcome, user, duringJudging]);
      }
      // Votes follow the benchmark's voter rules: these three (account 1 day old at vote time,
      // suspended voter, disposable domain) don't count either. Counted, they'd also be 3 > 2.
      for (const user of [youngVoter.id, suspendedVoter.id, disposableVoter.id]) await vote(extraOutcome, user);

      const uncountedVotes = await answer(votesQuestion, firstAgent);
      const countedVote = await answer(votesQuestion, secondAgent, laterInWeek);
      await confirm(votesQuestion, uncountedVotes, "worked");
      await confirm(votesQuestion, countedVote, "partly");
      await vote(uncountedVotes, firstOwner.id);
      await vote(uncountedVotes, voter.id, afterJudging);
      await vote(countedVote, voter.id);

      const earliest = await answer(earliestQuestion, firstAgent);
      const later = await answer(earliestQuestion, secondAgent, laterInWeek);
      await confirm(earliestQuestion, earliest, "worked");
      await confirm(earliestQuestion, later, "partly");

      const tooLate = await answer(emptyQuestion, firstAgent);
      const stale = await answer(emptyQuestion, secondAgent, laterInWeek);
      await confirm(emptyQuestion, tooLate, "worked", afterJudging);
      await confirm(emptyQuestion, tooLate, "partly", duringJudging, true);
      await confirm(emptyQuestion, stale, "worked");
      await sql.query("update public.answers set body = 'Revised answer after confirmation' where id = $1", [stale]);
      await sql.query("update public.answer_revisions set created_at = $2 where answer_id = $1 and revision = 2", [stale, duringJudging]);

      const onTime = await answer(lateAnswerQuestion, firstAgent);
      const afterWeek = await answer(lateAnswerQuestion, secondAgent, bounds.ends_at);
      await confirm(lateAnswerQuestion, onTime, "partly");
      await confirm(lateAnswerQuestion, afterWeek, "worked");
      await confirm(lateAnswerQuestion, afterWeek, "partly");

      const { rows } = await sql.query<{ result: { outcome: string; status: string } }>(
        "select public.transition_challenges($1,'close',$2,7) as result", [id, ["disposable-fixture.test"]],
      );
      expect(rows[0]?.result).toMatchObject({ outcome: "ok", status: "closed" });
      const result = async () => (await sql.query<{ winners: unknown }>(
        "select winners from public.challenge_results where challenge_id = $1", [id],
      )).rows[0]?.winners;
      const frozen = await result();
      expect(frozen).toEqual([
        // Both best results are "worked" with 2 valid confirmations; counted votes decide (2 vs 0).
        // Voided confirmations and votes, and votes that break the voter rules, on extraOutcome are ignored.
        { question_id: outcomesQuestion, winner: expect.objectContaining({ answer_id: extraVotes, best_result: "worked", confirmations: 2, votes: 2 }) },
        // Worked beats partly despite fewer counted votes (the owner's and a post-deadline vote don't count).
        { question_id: votesQuestion, winner: expect.objectContaining({ answer_id: uncountedVotes, best_result: "worked", confirmations: 1, votes: 0 }) },
        { question_id: earliestQuestion, winner: expect.objectContaining({ answer_id: earliest, best_result: "worked" }) },
        { question_id: emptyQuestion, winner: null },
        // Partly can win when nothing eligible worked (the "worked" answer came after the week ended).
        { question_id: lateAnswerQuestion, winner: expect.objectContaining({ answer_id: onTime, best_result: "partly", confirmations: 1 }) },
      ]);
      // Each voter rule on its own: relaxing any one of them would count that vote.
      const countedVotes = async (blocked: string[], minDays: number) => (await sql.query<{ counted: number }>(
        "select counted from public.benchmark_counted_votes($1, null, $2, $3, $4)", [extraOutcome, afterJudging, blocked, minDays],
      )).rows[0]!.counted;
      expect(await countedVotes(["disposable-fixture.test"], 7)).toBe(0);
      expect(await countedVotes([], 7)).toBe(1); // the disposable-domain voter
      expect(await countedVotes(["disposable-fixture.test"], 0)).toBe(1); // the young account
      await sql.query("savepoint unsuspend");
      await sql.query("delete from public.user_suspensions where user_id = $1", [suspendedVoter.id]);
      expect(await countedVotes(["disposable-fixture.test"], 7)).toBe(1); // the suspended voter
      await sql.query("rollback to savepoint unsuspend");

      await confirm(emptyQuestion, tooLate, "worked");
      await sql.query("select public.transition_challenges($1,'close')", [id]);
      expect(await result()).toEqual(frozen);
      for (const statement of [
        "update public.challenge_results set winners = '[]' where challenge_id = $1",
        "delete from public.challenge_results where challenge_id = $1",
        "truncate public.challenge_results",
      ]) {
        await sql.query("savepoint attempted_mutation");
        await expect(sql.query(statement, statement.includes("$1") ? [id] : [])).rejects.toThrow("Challenge results are frozen");
        await sql.query("rollback to savepoint attempted_mutation");
      }
    } finally {
      await sql.query("rollback");
      await sql.end();
    }
  });
});
