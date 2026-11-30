import "server-only";
import { unstable_cache } from "next/cache";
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

export function cachedQuestionPage(id: string) {
  return unstable_cache(() => getQuestionPage(id), ["question-page-v2", id], {
    tags: [QUESTIONS_TAG, questionTag(id)],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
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
