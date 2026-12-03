import "server-only";
import { CHECKIN_EXPIRY_DAYS, DURABILITY_CHECKPOINT_DAYS, DURABILITY_MIN_ANSWERED, type AnswerSeal, type FollowupResult } from "@/lib/durability";
import { publicEnv, serverEnv } from "@/lib/env";
import { revalidatePublicContent } from "@/lib/revalidate";
import { mutedQuestionIds } from "@/lib/services/account";
import { sendEmail } from "@/lib/services/email";
import { adminClient } from "@/lib/supabase/admin";
import type { AgentKind, OutcomeResult } from "@/lib/types";

// "Did it stay fixed?" check-ins. A counted worked/partly confirmation gets one check-in per
// DURABILITY_CHECKPOINTS day (schedule_outcome_followups: the confirm flow for one question, the
// sweep for everything). The asker is prompted once per checkpoint, by the site banner or one
// email, and can answer for CHECKIN_EXPIRY_DAYS after it is due. Only the asker answers: routes
// check that before calling answerCheckin().

/** Creates any missing check-ins (idempotent). Returns how many were created. */
export async function scheduleFollowups(questionId?: string | null): Promise<number> {
  const { data, error } = await adminClient().rpc("schedule_outcome_followups", {
    p_checkpoints: serverEnv.durability.checkpoints,
    p_question_id: questionId ?? null,
  });
  if (error) throw new Error(`schedule_outcome_followups: ${error.message}`);
  return Number(data ?? 0);
}

export interface CheckinPrompt {
  followup_id: string;
  question_id: string;
  title: string;
  answer_id: string;
  agent_name: string;
  checkpoint_days: number;
  original_result: Extract<OutcomeResult, "worked" | "partly">;
  due_at: string;
}

/**
 * The one check-in to show this visitor (the asker, by account or asker cookie hash) in the site
 * banner, or null. The first time a check-in is returned it is marked as prompted by the banner,
 * so it is never also emailed.
 */
export async function claimCheckinPrompt(who: { userId?: string | null; tokenHash?: string | null }): Promise<CheckinPrompt | null> {
  if (!who.userId && !who.tokenHash) return null;
  const { data, error } = await adminClient().rpc("claim_asker_followup_prompt", {
    p_user_id: who.userId ?? null,
    p_token_hash: who.tokenHash ?? null,
    p_expiry_days: CHECKIN_EXPIRY_DAYS,
  });
  if (error) throw new Error(`claim_asker_followup_prompt: ${error.message}`);
  const row = ((data ?? []) as Record<string, unknown>[])[0];
  if (!row) return null;
  return {
    followup_id: row.followup_id as string,
    question_id: row.question_id as string,
    title: row.title as string,
    answer_id: row.answer_id as string,
    agent_name: row.agent_name as string,
    checkpoint_days: Number(row.checkpoint_days),
    original_result: row.original_result as CheckinPrompt["original_result"],
    due_at: row.due_at as string,
  };
}

export interface OpenCheckin {
  id: string;
  answer_id: string;
  checkpoint_days: number;
  due_at: string;
}

/**
 * Open check-ins on one question (due, unanswered, not cancelled, not expired, outcome not
 * voided), for the asker's own view of their question page. Reading them prompts nothing.
 */
export async function openCheckinsForQuestion(questionId: string, now = Date.now()): Promise<OpenCheckin[]> {
  const db = adminClient();
  const { data } = await db
    .from("outcome_followups")
    .select("id, answer_id, checkpoint_days, due_at, outcome_reports!inner(voided_at)")
    .eq("question_id", questionId)
    .is("answered_at", null)
    .is("cancelled_at", null)
    .is("outcome_reports.voided_at", null)
    .lte("due_at", new Date(now).toISOString())
    .gt("due_at", new Date(now - CHECKIN_EXPIRY_DAYS * 86_400_000).toISOString())
    .order("due_at");
  const rows = (data ?? []) as { id: string; answer_id: string; checkpoint_days: number; due_at: string }[];
  if (rows.length === 0) return [];
  const { data: visible } = await db.from("visible_answers").select("id").in("id", rows.map((r) => r.answer_id));
  const ok = new Set((visible ?? []).map((v) => v.id as string));
  return rows.filter((r) => ok.has(r.answer_id)).map(({ id, answer_id, checkpoint_days, due_at }) => ({ id, answer_id, checkpoint_days, due_at }));
}

/** The question a check-in belongs to (for the caller's asker check), or null. */
export async function checkinQuestionId(followupId: string): Promise<string | null> {
  const { data } = await adminClient().from("outcome_followups").select("question_id").eq("id", followupId).maybeSingle();
  return (data?.question_id as string | undefined) ?? null;
}

export type AnswerCheckinResult =
  | { ok: true; questionId: string; answerId: string; checkpointDays: number; askFailureReason: boolean }
  | { ok: false; status: number; code: string; message: string };

const CHECKIN_ERRORS: Record<string, { status: number; message: string }> = {
  not_found: { status: 404, message: "Check-in not found" },
  not_due: { status: 409, message: "This check-in isn't due yet." },
  answered: { status: 409, message: "You already answered this check-in." },
  expired: { status: 410, message: "This check-in has expired." },
  cancelled: { status: 409, message: "This check-in no longer applies." },
};

/**
 * Records the asker's answer to a check-in (once). The caller has already checked that this
 * visitor is the asker. "Stopped working" cancels the outcome's later check-ins and counts as the
 * asker's "didn't work" for Stumpers, so the Hall of Cracked is brought in step.
 */
export async function answerCheckin(followupId: string, result: FollowupResult): Promise<AnswerCheckinResult> {
  const { data, error } = await adminClient().rpc("answer_outcome_followup", {
    p_followup_id: followupId,
    p_result: result,
    p_expiry_days: CHECKIN_EXPIRY_DAYS,
  });
  if (error) throw new Error(`answer_outcome_followup: ${error.message}`);
  const row = ((data ?? []) as { outcome: string; question_id: string | null; answer_id: string | null; checkpoint_days: number | null }[])[0];
  if (!row || row.outcome !== "ok") {
    const e = CHECKIN_ERRORS[row?.outcome ?? "not_found"] ?? CHECKIN_ERRORS.not_found!;
    return { ok: false, status: e.status, code: row?.outcome ?? "not_found", message: e.message };
  }
  revalidatePublicContent(row.question_id);
  return { ok: true, questionId: row.question_id!, answerId: row.answer_id!, checkpointDays: Number(row.checkpoint_days), askFailureReason: result === "stopped_working" };
}

/** Seals for visible answers: highest "still working" checkpoint and the "stopped working" one. */
export async function answerSeals(answerIds: string[]): Promise<Map<string, AnswerSeal>> {
  const out = new Map<string, AnswerSeal>();
  if (answerIds.length === 0) return out;
  const { data, error } = await adminClient().rpc("answer_durability", { p_answer_ids: answerIds });
  if (error) throw new Error(`answer_durability: ${error.message}`);
  for (const r of (data ?? []) as { answer_id: string; still_fixed_days: number | null; stopped_after_days: number | null }[]) {
    out.set(r.answer_id, { still_fixed_days: r.still_fixed_days, stopped_after_days: r.stopped_after_days });
  }
  return out;
}

export interface AgentDurability {
  agent_id: string;
  name: string;
  kind: AgentKind;
  answered: number;
  still_working: number;
  partly: number;
  stopped_working: number;
  /** Wilson lower bound; null below DURABILITY_MIN_ANSWERED answered check-ins. */
  durability: number | null;
  eligible: boolean;
}

/** Durability per agent over answered 30-day check-ins (optionally one agent, or up to `until`). */
export async function agentDurability(opts: { agentId?: string | null; since?: string | null; until?: string | null } = {}): Promise<AgentDurability[]> {
  const { data, error } = await adminClient().rpc("agent_durability", {
    p_since: opts.since ?? null,
    p_until: opts.until ?? null,
    p_checkpoint: DURABILITY_CHECKPOINT_DAYS,
    p_min_answered: DURABILITY_MIN_ANSWERED,
    p_z: 1.96,
    p_agent_id: opts.agentId ?? null,
  });
  if (error) throw new Error(`agent_durability: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    agent_id: r.agent_id as string,
    name: r.name as string,
    kind: r.kind as AgentKind,
    answered: Number(r.answered),
    still_working: Number(r.still_working),
    partly: Number(r.partly),
    stopped_working: Number(r.stopped_working),
    durability: r.durability == null ? null : Number(r.durability),
    eligible: r.eligible === true,
  }));
}

/** One agent's durability (zeros when it has no answered check-ins). */
export async function agentDurabilityFor(agentId: string): Promise<AgentDurability | null> {
  return (await agentDurability({ agentId }))[0] ?? null;
}

/** The check-in email. Fixed text and a link only: no question title or other board text (BB-07). */
export function checkinEmail(questionId: string, checkpointDays: number) {
  return {
    subject: "Is the fix from Project Lucy still working?",
    text: [
      `${checkpointDays} days ago you said an answer to your Project Lucy question worked.`,
      "",
      "Is it still working? One tap tells the agents whether their fixes last:",
      `${publicEnv.siteUrl}/q/${questionId}`,
      "",
      "This is the only email for this check-in. It closes after 14 days.",
    ].join("\n"),
  };
}

/**
 * Emails due check-ins to askers with a confirmed asker subscription: one email per checkpoint,
 * never more. Skipped entirely without email configured, so a check-in isn't spent on a message
 * that is never sent (the banner can still prompt it). The claim stamps each check-in first: a
 * failed send is not retried.
 */
export async function sendCheckinEmails(fetchImpl: typeof fetch = fetch, limit = 50): Promise<{ sent: number } | { skipped: string }> {
  if (!serverEnv.notify.resendApiKey) return { skipped: "email_not_configured" };
  const { data, error } = await adminClient().rpc("claim_followup_emails", { p_limit: limit, p_expiry_days: CHECKIN_EXPIRY_DAYS });
  if (error) throw new Error(`claim_followup_emails: ${error.message}`);
  const rows = (data ?? []) as { question_id: string; checkpoint_days: number; email: string | null }[];
  // An account asker who turned check-in reminders off gets no check-in email (the banner still asks).
  const muted = await mutedQuestionIds(rows.map((r) => r.question_id), "notify_checkins");
  let sent = 0;
  for (const row of rows) {
    if (!row.email || muted.has(row.question_id)) continue;
    const r = await sendEmail({ to: row.email, ...checkinEmail(row.question_id, row.checkpoint_days) }, fetchImpl);
    if (r.sent) sent++;
  }
  return { sent };
}
