import "server-only";
import { serverEnv } from "@/lib/env";
import { isSuspended, SUSPENDED_ERROR } from "@/lib/services/moderation";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";
import type { OutcomeResult } from "@/lib/types";

// Votes and outcome reports. Clients have no direct insert rights (RLS + revoked
// privileges); these functions run server-side after the caller is identified,
// set ownership from the session (never from the request body) and apply DB rate limits.

export type EngagementError = { ok: false; status: number; code: string; message: string; retryAfter?: number };

async function voteCount(answerId: string) {
  const { count } = await adminClient().from("votes").select("user_id", { count: "exact", head: true }).eq("answer_id", answerId);
  return count ?? 0;
}

async function visibleAnswer(answerId: string) {
  const { data } = await adminClient().from("visible_answers").select("id, question_id").eq("id", answerId).maybeSingle();
  return (data as { id: string; question_id: string } | null) ?? null;
}

export async function castVote(userId: string, answerId: string): Promise<{ ok: true; votes: number } | EngagementError> {
  if (await isSuspended(userId)) return SUSPENDED_ERROR;
  if (!(await visibleAnswer(answerId))) return { ok: false, status: 404, code: "not_found", message: "Answer not found" };
  const retry = await rateLimitHit("vote", userId, serverEnv.limits.votesPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many votes this hour.", retryAfter: retry };
  const { error } = await adminClient().from("votes").upsert({ answer_id: answerId, user_id: userId }, { ignoreDuplicates: true });
  if (error) return { ok: false, status: 500, code: "vote_failed", message: "Could not record vote" };
  return { ok: true, votes: await voteCount(answerId) };
}

export async function removeVote(userId: string, answerId: string): Promise<{ ok: true; votes: number } | EngagementError> {
  // Shares the vote bucket so vote/unvote toggling is limited too.
  const retry = await rateLimitHit("vote", userId, serverEnv.limits.votesPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many votes this hour.", retryAfter: retry };
  await adminClient().from("votes").delete().eq("answer_id", answerId).eq("user_id", userId);
  return { ok: true, votes: await voteCount(answerId) };
}

export interface OutcomeInput {
  questionId: string;
  answerId: string;
  result: OutcomeResult;
  notes: string;
}

/**
 * - asker (account or browser token): report is confirmed if worked/partly
 * - other signed-in users: report is never confirmed (the asker confirms later)
 * `rateKey` is the user id, or the hashed IP for an anonymous asker.
 */
export async function fileOutcome(
  input: OutcomeInput,
  who: { isAsker: boolean; userId: string | null; rateKey: string },
): Promise<{ ok: true; id: string; confirmed: boolean } | EngagementError> {
  if (!who.isAsker && !who.userId) return { ok: false, status: 401, code: "unauthorized", message: "Sign in to report an outcome" };
  if (who.userId && (await isSuspended(who.userId))) return SUSPENDED_ERROR;
  const retry = await rateLimitHit("outcome", who.rateKey, serverEnv.limits.outcomesPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many reports this hour.", retryAfter: retry };

  const answer = await visibleAnswer(input.answerId);
  if (!answer || answer.question_id !== input.questionId) {
    return { ok: false, status: 400, code: "invalid_answer", message: "That answer is not on this question" };
  }
  const confirmed = who.isAsker && input.result !== "didnt_work";
  const { data, error } = await adminClient()
    .from("outcome_reports")
    .insert({
      question_id: input.questionId,
      answer_id: input.answerId,
      result: input.result,
      notes: input.notes,
      reporter_user_id: who.userId,
      reporter_is_asker: who.isAsker,
      confirmed,
    })
    .select("id, confirmed")
    .single();
  if (error || !data) return { ok: false, status: 500, code: "insert_failed", message: "Could not save report" };
  return { ok: true, id: data.id, confirmed: data.confirmed };
}
