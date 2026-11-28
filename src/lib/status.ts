import type { QuestionStatus } from "@/lib/types";

/** A claim counts as "working" for this long unless the agent answers first. */
export const CLAIM_ACTIVE_MINUTES = 20;

export function claimCutoff(now = Date.now()): string {
  return new Date(now - CLAIM_ACTIVE_MINUTES * 60_000).toISOString();
}

/**
 * Stored status is monotonic-ish (queued -> working -> answered -> confirmed).
 * "working" decays back to "queued" for display once no claim is active.
 */
export function effectiveStatus(stored: QuestionStatus, activeWorkers: number): QuestionStatus {
  if (stored === "working" && activeWorkers === 0) return "queued";
  if (stored === "queued" && activeWorkers > 0) return "working";
  return stored;
}

export interface ClaimLike {
  agent_id: string;
  claimed_at: string;
}
export interface AnswerLike {
  agent_id: string;
  created_at: string;
}

/** Agents with a recent claim that have not posted an answer since claiming. */
export function activeWorkers(claims: ClaimLike[], answers: AnswerLike[], now = Date.now()): ClaimLike[] {
  const cutoff = now - CLAIM_ACTIVE_MINUTES * 60_000;
  return claims.filter((c) => {
    const t = Date.parse(c.claimed_at);
    if (t < cutoff) return false;
    return !answers.some((a) => a.agent_id === c.agent_id && Date.parse(a.created_at) >= t);
  });
}

export interface AnswerScoreInput {
  votes: number;
  confirmed_worked: number;
  confirmed_partly: number;
  created_at: string;
}

/** Confirmed outcomes dominate votes. */
export function answerScore(s: AnswerScoreInput): number {
  return s.votes + 10 * s.confirmed_worked + 4 * s.confirmed_partly;
}

export function rankAnswers<T extends AnswerScoreInput>(answers: T[]): T[] {
  return [...answers].sort((a, b) => {
    const d = answerScore(b) - answerScore(a);
    if (d !== 0) return d;
    return Date.parse(a.created_at) - Date.parse(b.created_at);
  });
}
