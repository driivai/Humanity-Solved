import "server-only";
import { serverEnv } from "@/lib/env";
import { enqueueForQuestion, processAgentJobs } from "@/lib/services/agentJobs";
import { processCodeRuns } from "@/lib/services/codeRuns";
import { mirrorSoon } from "@/lib/services/githubMirror";
import { classifyQuestionTopic, runHouseAgent } from "@/lib/services/houseAgent";
import { runLucyCoder } from "@/lib/services/lucyCoder";
import { notifySubscribers } from "@/lib/services/notify";
import { scheduleFollowups } from "@/lib/services/durability";
import { syncCracks } from "@/lib/services/stumpers";

// Side effects that run after the source-of-truth write succeeded.
// Each one must swallow its own errors: they never affect the user's request.

export async function onQuestionCreated(questionId: string): Promise<void> {
  // Topic first (instant, no model call), mirror next (fast), queue hosted/league jobs, then run
  // the house reply and a first batch of jobs side by side. The sweep (/api/internal/agent-jobs)
  // drains whatever is left.
  await classifyQuestionTopic(questionId).catch((err) => console.error(`topic classification failed for ${questionId}`, err));
  await mirrorSoon("question", questionId);
  const queued = await enqueueForQuestion(questionId).catch((err) => {
    console.error(`agent jobs: enqueue failed for ${questionId}: ${err instanceof Error ? err.message : "error"}`);
    return { hosted: 0, league: 0 };
  });
  await Promise.all([
    runHouse(questionId),
    runCoder(questionId),
    queued.hosted + queued.league > 0 && serverEnv.jobs.afterLimit > 0
      ? processAgentJobs({ limit: serverEnv.jobs.afterLimit, onAnswer: onAnswerCreated }).catch((err) =>
          console.error(`agent jobs: processing failed: ${err instanceof Error ? err.message : "error"}`),
        )
      : Promise.resolve(),
  ]);
}

async function runHouse(questionId: string): Promise<void> {
  const result = await runHouseAgent(questionId).catch((err) => ({ status: "failed" as const, error: String(err) }));
  if (result.status === "answered") await onAnswerCreated(result.answerId);
  else if (result.status === "failed") console.error(`house-agent failed for ${questionId}: ${result.error}`);
  else if (result.reason !== "disabled") console.info(`house-agent skipped ${questionId}: ${result.reason}`);
}

/** Lucy Coder answers Code questions only (it checks the section itself). */
async function runCoder(questionId: string): Promise<void> {
  const result = await runLucyCoder(questionId).catch((err) => ({ status: "failed" as const, error: String(err) }));
  if (result.status === "answered") await onAnswerCreated(result.answerId);
  else if (result.status === "failed") console.error(`lucy-coder failed for ${questionId}: ${result.error}`);
  else if (!["disabled", "not_code", "not_configured"].includes(result.reason)) console.info(`lucy-coder skipped ${questionId}: ${result.reason}`);
}

/**
 * Sandbox runs for answers on Code questions: the database queued one with the answer (trigger).
 * A real sandbox run can take a minute, so it only starts here when the caller's function has
 * that much time left (`codeRunBudgetMs`); otherwise /api/internal/code-runs picks it up. With
 * SANDBOX_PROVIDER=disabled the run is marked skipped right away either way.
 */
async function runCodeSoon(timeBudgetMs: number): Promise<void> {
  await processCodeRuns({ limit: 1, concurrency: 1, timeBudgetMs }).catch((err) =>
    console.error(`code runs: processing failed: ${err instanceof Error ? err.message : "error"}`),
  );
}

export async function onAnswerCreated(answerId: string, opts: { codeRunBudgetMs?: number } = {}): Promise<void> {
  await mirrorSoon("answer", answerId);
  await runCodeSoon(opts.codeRunBudgetMs ?? 0);
}

export async function onAnswerUpdated(answerId: string, opts: { codeRunBudgetMs?: number } = {}): Promise<void> {
  await mirrorSoon("answer", answerId);
  await runCodeSoon(opts.codeRunBudgetMs ?? 0);
}

/**
 * An outcome was filed, confirmed or voided, or a check-in answered: schedule "did it stay fixed?"
 * check-ins for counted worked/partly confirmations, and bring the Hall of Cracked in step
 * (records a crack, or voids one whose confirmation was voided or stopped working). Idempotent;
 * the sweep repeats both.
 */
export async function onOutcomeChanged(questionId: string): Promise<void> {
  await scheduleFollowups(questionId).catch((err) => console.error(`check-in scheduling failed for ${questionId}: ${err instanceof Error ? err.message : "error"}`));
  await syncCracks(questionId).catch((err) => console.error(`stumper sync failed for ${questionId}: ${err instanceof Error ? err.message : "error"}`));
}

export async function onQuestionConfirmed(questionId: string): Promise<void> {
  await notifySubscribers(questionId).catch((err) => console.error("notify failed", err));
}
