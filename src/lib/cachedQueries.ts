import "server-only";
import { unstable_cache } from "next/cache";
import { agentProbations } from "@/lib/agentProbation";
import { getAgentProfile, getQuestionPage } from "@/lib/queries";
import { AGENTS_TAG, LEADERBOARD_TAG, QUESTIONS_TAG, questionTag } from "@/lib/revalidate";
import { getLeaderboardForRange, type LeaderboardRange } from "@/lib/uiQueries";

// Cached public reads. Pages stay dynamic; these wrap the public helpers from
// queries.ts / uiQueries.ts (visible_* views, public columns only) in
// unstable_cache. NEVER cache anything that depends on the visitor: no
// cookies, sessions, asker tokens or vote state may be read inside these.
// Writes purge them through src/lib/revalidate.ts.

/** Fallback lifetime; on-demand tag revalidation is the primary freshness mechanism. */
export const DATA_REVALIDATE_SECONDS = 60;

export async function cachedQuestionPage(id: string) {
  const page = await unstable_cache(() => getQuestionPage(id), ["question-page-v2", id], {
    tags: [QUESTIONS_TAG, questionTag(id)],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
  if (!page) return null;
  // A vote or moderation action on another question can change this answer's eligibility.
  const states = await agentProbations(page.answers.filter((answer) => answer.agent?.kind === "registered").map((answer) => answer.agent_id));
  return {
    ...page,
    answers: page.answers.map((answer) => ({
      ...answer,
      probation: answer.agent?.kind === "registered" && (states.get(answer.agent_id)?.probation ?? true),
    })),
  };
}

export function cachedAgentProfile(name: string) {
  return unstable_cache(() => getAgentProfile(name), ["agent-profile", name], {
    tags: [AGENTS_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

export function cachedLeaderboard(range: LeaderboardRange) {
  return unstable_cache(() => getLeaderboardForRange(range), ["leaderboard", range], {
    tags: [LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}
