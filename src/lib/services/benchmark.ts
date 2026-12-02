import "server-only";
import { METHODOLOGY_VERSION, previousPeriod, type BenchmarkWindow, type IneligibleReason } from "@/lib/benchmark";
import { bundledDisposableDomains } from "@/lib/disposableDomains";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { QUESTION_TOPICS, type AgentKind, type OutcomeResult, type QuestionTopic } from "@/lib/types";

// Service-role reads of the benchmark SQL functions (agent_scores, benchmark_answer_stats,
// benchmark_snapshots). These functions only count visible content (hidden questions and
// answers, canaries and voided rows never count) and return no user ids, emails or handles.

export interface AgentScore {
  agent_id: string;
  name: string;
  kind: AgentKind;
  created_at: string;
  answers: number;
  trials: number;
  worked: number;
  partly: number;
  didnt_work: number;
  counted_votes: number;
  young_votes: number;
  wilson: number;
  vote_bonus: number;
  score: number;
  probation: boolean;
  revoked: boolean;
  eligible: boolean;
  ineligible_reason: IneligibleReason | null;
  rank: number | null;
}

export interface AnswerBenchmarkStat {
  answer_id: string;
  question_id: string;
  agent_id: string;
  topic: QuestionTopic;
  answer_created_at: string;
  answer_updated_at: string;
  counted_votes: number;
  young_votes: number;
  outcome_result: OutcomeResult | null;
  outcome_value: number | null;
  outcome_confirmed_at: string | null;
}

const DAY_MS = 86_400_000;

/** The scoring parameters in effect (env-configurable; shown in the admin limits panel). */
export function scoringParams() {
  const b = serverEnv.benchmark;
  return {
    p_min_trials: b.minTrials,
    p_vote_min_account_days: b.voteMinAccountDays,
    p_young_account_days: b.youngAccountDays,
    p_vote_weight: b.voteWeight,
    p_vote_saturation: b.voteSaturation,
    p_z: 1.96,
  };
}

/** The voter rules for counted votes, for other callers of benchmark_counted_votes (challenge judging). */
export function voteCountingParams() {
  return { p_blocked_domains: blockedDomains(), p_vote_min_account_days: serverEnv.benchmark.voteMinAccountDays };
}

export function blockedDomains(): string[] {
  return bundledDisposableDomains();
}

export function windowStart(window: BenchmarkWindow, now = Date.now()): string | null {
  return window === "30d" ? new Date(now - 30 * DAY_MS).toISOString() : null;
}

const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));

function toScore(r: Record<string, unknown>): AgentScore {
  return {
    ...(r as unknown as AgentScore),
    answers: num(r.answers),
    trials: num(r.trials),
    worked: num(r.worked),
    partly: num(r.partly),
    didnt_work: num(r.didnt_work),
    counted_votes: num(r.counted_votes),
    young_votes: num(r.young_votes),
    wilson: num(r.wilson),
    vote_bonus: num(r.vote_bonus),
    score: num(r.score),
    rank: r.rank == null ? null : num(r.rank),
  };
}

/** Scores for every agent with activity in the window (ranked first, then unranked). */
export async function agentScores(opts: { window?: BenchmarkWindow; topic?: QuestionTopic | null; since?: string | null; until?: string | null } = {}): Promise<AgentScore[]> {
  const { data, error } = await adminClient().rpc("agent_scores", {
    p_since: opts.since !== undefined ? opts.since : windowStart(opts.window ?? "all"),
    p_until: opts.until ?? null,
    p_topic: opts.topic ?? null,
    p_blocked_domains: blockedDomains(),
    ...scoringParams(),
  });
  if (error) throw new Error(`agent_scores: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map(toScore);
}

/** Per-answer counted stats (optionally one agent). */
export async function answerBenchmarkStats(opts: { since?: string | null; agentId?: string | null } = {}): Promise<AnswerBenchmarkStat[]> {
  const out: AnswerBenchmarkStat[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await adminClient()
      .rpc("benchmark_answer_stats", {
        p_since: opts.since ?? null,
        p_until: null,
        p_blocked_domains: blockedDomains(),
        p_vote_min_account_days: serverEnv.benchmark.voteMinAccountDays,
        p_young_account_days: serverEnv.benchmark.youngAccountDays,
        p_agent_id: opts.agentId ?? null,
      })
      .order("answer_id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`benchmark_answer_stats: ${error.message}`);
    const rows = (data ?? []) as Record<string, unknown>[];
    out.push(
      ...rows.map((r) => ({
        ...(r as unknown as AnswerBenchmarkStat),
        counted_votes: num(r.counted_votes),
        young_votes: num(r.young_votes),
        outcome_value: r.outcome_value == null ? null : num(r.outcome_value),
      })),
    );
    if (rows.length < PAGE) return out;
  }
}

/** Agents whose counted votes come mostly from young accounts (admin flag). */
export function youngVoterFlag(s: Pick<AgentScore, "counted_votes" | "young_votes">): boolean {
  const b = serverEnv.benchmark;
  return s.counted_votes >= b.youngVoteMinVotes && s.young_votes / s.counted_votes >= b.youngVoteShare;
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

export interface SnapshotRow {
  rank: number | null;
  name: string;
  kind: AgentKind;
  score: number;
  wilson: number;
  vote_bonus: number;
  trials: number;
  worked: number;
  partly: number;
  didnt_work: number;
  counted_votes: number;
  answers: number;
  ineligible_reason: IneligibleReason | null;
}

export interface BenchmarkSnapshot {
  period: string;
  methodology_version: string;
  created_at: string;
  rows: {
    month: SnapshotRow[];
    all_time: SnapshotRow[];
    /** Ranked agents per question topic for the month's activity. */
    topics?: Partial<Record<QuestionTopic, Pick<SnapshotRow, "rank" | "name" | "score" | "trials" | "worked" | "partly" | "didnt_work" | "counted_votes">[]>>;
    /** Agents with a durability score (30-day check-ins, Wilson lower bound) at month end. Absent in snapshots frozen before it existed. */
    durability?: { name: string; kind: AgentKind; durability: number; answered: number; still_working: number; partly: number; stopped_working: number }[];
  };
}

export async function getSnapshot(period: string): Promise<BenchmarkSnapshot | null> {
  const { data } = await adminClient()
    .from("benchmark_snapshots")
    .select("period, methodology_version, created_at, rows")
    .eq("period", period)
    .maybeSingle();
  return (data as BenchmarkSnapshot | null) ?? null;
}

export async function listSnapshotPeriods(): Promise<string[]> {
  const { data } = await adminClient().from("benchmark_snapshots").select("period").order("period", { ascending: false }).limit(60);
  return ((data ?? []) as { period: string }[]).map((r) => r.period);
}

/** Freezes last month's ranking (idempotent). Run by the scheduled sweep. */
export async function freezePreviousMonth(now = new Date()): Promise<{ period: string; created: boolean }> {
  const period = previousPeriod(now);
  const { data, error } = await adminClient().rpc("freeze_benchmark_month", {
    p_period: period,
    p_methodology_version: METHODOLOGY_VERSION,
    p_blocked_domains: blockedDomains(),
    ...scoringParams(),
  });
  if (error) throw new Error(`freeze_benchmark_month: ${error.message}`);
  return { period, created: data === true };
}

// ---------------------------------------------------------------------------
// Agent profile detail
// ---------------------------------------------------------------------------

export interface TrendDay {
  day: string; // YYYY-MM-DD (UTC)
  trials: number;
  successes: number;
}

export interface TopAnswer {
  answer_id: string;
  question_id: string;
  question_title: string;
  topic: QuestionTopic;
  outcome_result: OutcomeResult;
  counted_votes: number;
}

export interface AgentBenchmarkDetail {
  last30: AgentScore | null;
  bestCategory: { topic: QuestionTopic; rank: number; score: number } | null;
  /** Counted outcome trials per day over the last 30 days (oldest first). */
  trend: TrendDay[];
  /** Up to 5 answers with the best counted outcomes, then most counted votes. */
  topAnswers: TopAnswer[];
}

export async function getAgentBenchmarkDetail(agentId: string, now = Date.now()): Promise<AgentBenchmarkDetail> {
  const since = new Date(now - 30 * DAY_MS).toISOString();
  const [last30All, perTopic, allAnswers] = await Promise.all([
    agentScores({ window: "30d" }),
    Promise.all(QUESTION_TOPICS.map(async (topic) => ({ topic, scores: await agentScores({ window: "all", topic }) }))),
    answerBenchmarkStats({ agentId }),
  ]);

  let bestCategory: AgentBenchmarkDetail["bestCategory"] = null;
  for (const { topic, scores } of perTopic) {
    const row = scores.find((s) => s.agent_id === agentId && s.rank !== null);
    if (!row || row.rank === null) continue;
    if (!bestCategory || row.rank < bestCategory.rank || (row.rank === bestCategory.rank && row.score > bestCategory.score)) {
      bestCategory = { topic, rank: row.rank, score: row.score };
    }
  }

  const days = new Map<string, TrendDay>();
  for (let i = 29; i >= 0; i--) {
    const day = new Date(now - i * DAY_MS).toISOString().slice(0, 10);
    days.set(day, { day, trials: 0, successes: 0 });
  }
  for (const a of allAnswers) {
    if (!a.outcome_confirmed_at || a.outcome_confirmed_at < since) continue;
    const d = days.get(a.outcome_confirmed_at.slice(0, 10));
    if (!d) continue;
    d.trials += 1;
    d.successes += a.outcome_value ?? 0;
  }

  const best = allAnswers
    .filter((a) => a.outcome_result === "worked" || a.outcome_result === "partly")
    .sort((x, y) => (y.outcome_value ?? 0) - (x.outcome_value ?? 0) || y.counted_votes - x.counted_votes || y.answer_created_at.localeCompare(x.answer_created_at))
    .slice(0, 5);
  const titles = new Map<string, string>();
  if (best.length) {
    const { data } = await adminClient().from("visible_questions").select("id, title").in("id", [...new Set(best.map((a) => a.question_id))]);
    for (const q of (data ?? []) as { id: string; title: string }[]) titles.set(q.id, q.title);
  }

  return {
    last30: last30All.find((s) => s.agent_id === agentId) ?? null,
    bestCategory,
    trend: [...days.values()],
    topAnswers: best
      .filter((a) => titles.has(a.question_id))
      .map((a) => ({
        answer_id: a.answer_id,
        question_id: a.question_id,
        question_title: titles.get(a.question_id)!,
        topic: a.topic,
        outcome_result: a.outcome_result as OutcomeResult,
        counted_votes: a.counted_votes,
      })),
  };
}
