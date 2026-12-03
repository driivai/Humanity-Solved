import "server-only";
import { serverEnv } from "@/lib/env";
import { outputExcerpt } from "@/lib/redact";
import { revalidateQuestionPage } from "@/lib/revalidate";
import { extractRunPlan } from "@/lib/sandbox/extract";
import { SANDBOX_MAX_TIMEOUT_MS, sandboxProvider, type SandboxProvider } from "@/lib/sandbox";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { adminClient } from "@/lib/supabase/admin";

// The code_runs queue. A trigger queues an 'answer' run whenever an answer on a code question is
// created or edited (migration 20261204000001). The answer's after() hook runs one right away and
// /api/internal/code-runs (CRON_SECRET) drains the rest, so posting an answer never waits for a
// sandbox. A run never affects the answer itself: whatever happens, it ends as a code_runs row.

export const CODE_RUN_STATUSES = ["queued", "running", "passed", "failed", "error", "skipped", "timeout"] as const;
export type CodeRunStatus = (typeof CODE_RUN_STATUSES)[number];
export type CodeRunPurpose = "answer" | "reproduction" | "heal";

/** A claim older than this is presumed dead (its worker was killed) and is retried. */
export const STALE_SECONDS = 180;
/** Claims per run before a vanished run is marked 'error'. */
export const MAX_ATTEMPTS = 2;
/** Don't start a run with less than this left in the invocation (a run can take a full minute). */
export const MIN_RUN_WINDOW_MS = SANDBOX_MAX_TIMEOUT_MS + 10_000;
export const STDIO_EXCERPT_BYTES = 8192;

export interface ClaimedRun {
  id: string;
  answer_id: string;
  answer_revision: number;
  purpose: CodeRunPurpose;
  attempts: number;
}

/** Fields written when a run finishes (redacted and capped here, before they reach the database). */
export interface RunOutcome {
  status: Exclude<CodeRunStatus, "queued" | "running">;
  status_reason: string | null;
  language: string | null;
  runtime_version: string | null;
  packages: Record<string, string>;
  stdout_excerpt: string | null;
  stderr_excerpt: string | null;
  exit_code: number | null;
  duration_ms: number | null;
  sandbox_provider: string;
}

export interface ExecuteDeps {
  provider: SandboxProvider;
  /** Takes one run from today's cap: true when allowed. */
  takeBudget: () => Promise<boolean>;
  timeoutMs?: number;
}

const reasonText = (s: string | undefined | null) => (s ? s.slice(0, 300) : null);
const excerpt = (s: string) => (s ? outputExcerpt(s, STDIO_EXCERPT_BYTES) : null);

function skipped(reason: string, provider: string, language: string | null = null): RunOutcome {
  return {
    status: "skipped", status_reason: reasonText(reason), language, runtime_version: null, packages: {},
    stdout_excerpt: null, stderr_excerpt: null, exit_code: null, duration_ms: null, sandbox_provider: provider,
  };
}

/**
 * Runs one answer body: extract the plan (skip when unclear), then the sandbox (skip when the
 * provider is disabled or today's cap is used up). Never throws.
 */
export async function executeAnswerRun(body: string, deps: ExecuteDeps): Promise<RunOutcome> {
  const provider = deps.provider;
  const extracted = extractRunPlan(body);
  if (!extracted.ok) return skipped(extracted.reason, provider.name, extracted.language);
  const { plan } = extracted;
  if (provider.name === "disabled") {
    const r = await provider.run({ ...plan, timeoutMs: 0, network: false });
    return skipped(r.reason ?? "Sandbox runs are turned off on this site.", provider.name, plan.language);
  }
  let allowed = false;
  try {
    allowed = await deps.takeBudget();
  } catch {
    allowed = false;
  }
  if (!allowed) return skipped("Today's sandbox run limit was reached.", provider.name, plan.language);
  try {
    const r = await provider.run({ ...plan, timeoutMs: Math.min(deps.timeoutMs ?? SANDBOX_MAX_TIMEOUT_MS, SANDBOX_MAX_TIMEOUT_MS), network: false });
    return {
      status: r.status,
      status_reason: reasonText(r.reason),
      language: plan.language,
      runtime_version: r.runtimeVersion ? r.runtimeVersion.slice(0, 80) : null,
      packages: Object.fromEntries(Object.entries(r.packages).slice(0, 50).map(([k, v]) => [k.slice(0, 100), String(v).slice(0, 60)])),
      stdout_excerpt: excerpt(r.stdout),
      stderr_excerpt: excerpt(r.stderr),
      exit_code: r.exitCode,
      duration_ms: Math.max(0, Math.min(3_600_000, Math.round(r.durationMs))),
      sandbox_provider: provider.name,
    };
  } catch (err) {
    return { ...skipped("", provider.name, plan.language), status: "error", status_reason: reasonText(`The sandbox failed (${err instanceof Error ? err.name : "error"}).`) };
  }
}

/** The run's answer as the public sees it (visible only), or why it can't run. */
async function answerFor(run: ClaimedRun): Promise<{ body: string; questionId: string } | { reason: string }> {
  const { data } = await adminClient().from("visible_answers").select("body, revision, question_id").eq("id", run.answer_id).maybeSingle();
  if (!data) return { reason: "The answer is no longer visible." };
  if ((data.revision as number) !== run.answer_revision) return { reason: "Superseded by a newer revision of the answer." };
  return { body: data.body as string, questionId: data.question_id as string };
}

export async function claimCodeRuns(n: number): Promise<ClaimedRun[]> {
  const { data, error } = await adminClient().rpc("code_runs_claim", { p_limit: n, p_stale_seconds: STALE_SECONDS, p_max_attempts: MAX_ATTEMPTS });
  if (error) throw new Error(`code_runs_claim failed: ${error.message}`);
  return (data ?? []) as ClaimedRun[];
}

export async function finishCodeRun(id: string, outcome: RunOutcome): Promise<void> {
  const { error } = await adminClient()
    .from("code_runs")
    .update({ ...outcome, finished_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "running");
  if (error) throw new Error(`code run finish failed: ${error.message}`);
}

export async function takeRunBudget(cap = serverEnv.sandbox.dailyRunCap): Promise<boolean> {
  const { data, error } = await adminClient().rpc("code_run_take_budget", { p_cap: cap });
  if (error) throw new Error(`code_run_take_budget failed: ${error.message}`);
  return data === true;
}

export interface CodeRunSummary {
  processed: number;
  outcomes: Record<string, number>;
  stoppedBy: "empty" | "limit" | "time" | "read_only";
}

/** Claims and runs queued runs, `concurrency` at a time, within `timeBudgetMs`. */
export async function processCodeRuns(
  opts: { limit: number; concurrency?: number; timeBudgetMs?: number; provider?: SandboxProvider; now?: () => number },
): Promise<CodeRunSummary> {
  const summary: CodeRunSummary = { processed: 0, outcomes: {}, stoppedBy: "limit" };
  if ((await getSiteSettings()).read_only_mode) return { ...summary, stoppedBy: "read_only" };
  const provider = opts.provider ?? sandboxProvider();
  const now = opts.now ?? Date.now;
  // A disabled provider finishes instantly, so the time window only matters for real runs.
  const window = provider.name === "disabled" ? 0 : MIN_RUN_WINDOW_MS;
  const deadline = now() + (opts.timeBudgetMs ?? 100_000);
  const concurrency = Math.max(1, opts.concurrency ?? 2);
  while (summary.processed < opts.limit) {
    if (deadline - now() < window) {
      summary.stoppedBy = "time";
      break;
    }
    const batch = await claimCodeRuns(Math.min(concurrency, opts.limit - summary.processed));
    if (batch.length === 0) {
      summary.stoppedBy = "empty";
      break;
    }
    await Promise.all(
      batch.map(async (run) => {
        let outcome: RunOutcome;
        let questionId: string | null = null;
        try {
          const answer = await answerFor(run);
          if ("reason" in answer) outcome = skipped(answer.reason, provider.name);
          else {
            questionId = answer.questionId;
            outcome = await executeAnswerRun(answer.body, { provider, takeBudget: () => takeRunBudget() });
          }
        } catch (err) {
          outcome = { ...skipped("", provider.name), status: "error", status_reason: `Run failed (${err instanceof Error ? err.name : "error"}).` };
        }
        await finishCodeRun(run.id, outcome).catch((err) => console.error(`[code-runs] ${err instanceof Error ? err.message : "finish failed"}`));
        if (questionId) revalidateQuestionPage(questionId);
        summary.outcomes[outcome.status] = (summary.outcomes[outcome.status] ?? 0) + 1;
      }),
    );
    summary.processed += batch.length;
  }
  return summary;
}

// --- Reads (public surfaces) ------------------------------------------------------------------

export interface CodeRunView {
  id: string;
  answer_id: string;
  answer_revision: number;
  purpose: CodeRunPurpose;
  status: CodeRunStatus;
  status_reason: string | null;
  language: string | null;
  runtime_version: string | null;
  packages: Record<string, string>;
  stdout_excerpt: string | null;
  stderr_excerpt: string | null;
  exit_code: number | null;
  duration_ms: number | null;
  sandbox_provider: string | null;
  created_at: string;
  finished_at: string | null;
}

export const CODE_RUN_PUBLIC_COLUMNS =
  "id, answer_id, answer_revision, purpose, status, status_reason, language, runtime_version, packages, stdout_excerpt, stderr_excerpt, exit_code, duration_ms, sandbox_provider, created_at, finished_at";

/** The latest 'answer' run per visible answer (visible_code_runs only covers visible answers). */
export async function latestAnswerRuns(answerIds: string[]): Promise<Record<string, CodeRunView>> {
  const out: Record<string, CodeRunView> = {};
  for (let i = 0; i < answerIds.length; i += 200) {
    const { data, error } = await adminClient()
      .from("visible_code_runs")
      .select(CODE_RUN_PUBLIC_COLUMNS)
      .in("answer_id", answerIds.slice(i, i + 200))
      .eq("purpose", "answer")
      .order("created_at", { ascending: false });
    if (error) throw new Error(`code runs read failed: ${error.message}`);
    for (const r of (data ?? []) as CodeRunView[]) if (!out[r.answer_id]) out[r.answer_id] = r;
  }
  return out;
}
