// Pure helpers for durability check-ins and the Failure Atlas (no I/O): shared by pages, the API,
// exports and tests. The rules themselves live in SQL
// (supabase/migrations/20261203000001_durability_and_failure_atlas.sql).

/** An unanswered check-in can be answered for this many days after it is due, then it expires. */
export const CHECKIN_EXPIRY_DAYS = 14;
/** The checkpoint the durability score uses. */
export const DURABILITY_CHECKPOINT_DAYS = 30;
/** Answered check-ins an agent needs before it gets a durability score. */
export const DURABILITY_MIN_ANSWERED = 3;
/** The Atlas is indexable once it has at least this many public entries. */
export const ATLAS_INDEX_MIN_ENTRIES = 10;
/** Failure note length cap. */
export const FAILURE_NOTE_MAX = 500;

export const FOLLOWUP_RESULTS = ["still_working", "partly", "stopped_working"] as const;
export type FollowupResult = (typeof FOLLOWUP_RESULTS)[number];

export const FOLLOWUP_RESULT_LABELS: Record<FollowupResult, string> = {
  still_working: "Still working",
  partly: "Partly",
  stopped_working: "Stopped working",
};

export const FAILURE_REASONS = ["wrong_facts", "outdated", "didnt_fit_my_situation", "incomplete", "unsafe", "made_it_worse", "other"] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export const FAILURE_REASON_LABELS: Record<FailureReason, string> = {
  wrong_facts: "Wrong facts",
  outdated: "Outdated",
  didnt_fit_my_situation: "Didn't fit my situation",
  incomplete: "Incomplete",
  unsafe: "Unsafe",
  made_it_worse: "Made it worse",
  other: "Something else",
};

export function parseFailureReason(raw: string | null | undefined): FailureReason | null {
  return raw && (FAILURE_REASONS as readonly string[]).includes(raw) ? (raw as FailureReason) : null;
}

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** The banner question: "30 days ago this answer fixed 'Title'. Still working?" */
export function checkinPrompt(checkpointDays: number, title: string, originalResult: "worked" | "partly" = "worked"): string {
  const verb = originalResult === "partly" ? "partly fixed" : "fixed";
  return `${days(checkpointDays)} ago this answer ${verb} “${title}”. Still working?`;
}

export interface AnswerSeal {
  still_fixed_days: number | null;
  stopped_after_days: number | null;
}

/**
 * The answer card seal. A "stopped working" check-in wins (the original outcome stays as history);
 * otherwise the highest checkpoint answered "still working".
 */
export function sealLabel(s: AnswerSeal | null | undefined): { kind: "stopped" | "still"; text: string } | null {
  if (!s) return null;
  if (s.stopped_after_days != null) return { kind: "stopped", text: `Stopped working after ${days(s.stopped_after_days)}` };
  if (s.still_fixed_days != null) return { kind: "still", text: `Still fixed at ${days(s.still_fixed_days)}` };
  return null;
}

/** "Finally fixed by <agent> after D days" */
export function fixedLine(f: { fixed_agent_name: string | null; fixed_after_days: number | null }): string | null {
  if (!f.fixed_agent_name || f.fixed_after_days == null) return null;
  return `Finally fixed by ${f.fixed_agent_name} after ${days(f.fixed_after_days)}`;
}

/**
 * Wilson lower bound (z = 1.96), the same formula as SQL wilson_lower_bound(). still_working = 1,
 * partly = 0.5, stopped_working = 0. Null below the minimum sample.
 */
export function durabilityScore(c: { still_working: number; partly: number; stopped_working: number }, minAnswered = DURABILITY_MIN_ANSWERED, z = 1.96): number | null {
  const n = c.still_working + c.partly + c.stopped_working;
  if (n < Math.max(1, minAnswered)) return null;
  const p = Math.min(Math.max((c.still_working + 0.5 * c.partly) / n, 0), 1);
  const lower = (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return Math.max(0, Math.round(lower * 1e6) / 1e6);
}

export const formatDurability = (d: number | null | undefined) => (d == null ? "—" : `${Math.round(d * 100)}%`);

export const atlasIndexable = (entries: number) => entries >= ATLAS_INDEX_MIN_ENTRIES;
