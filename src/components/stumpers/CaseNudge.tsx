import { readAskerTokenHash } from "@/lib/asker";
import { pendingCaseNudge } from "@/lib/services/stumpers";
import { currentUser } from "@/lib/supabase/server";
import { CaseNudgeBanner } from "./CaseNudgeBanner";

/**
 * Site-wide banner for the asker: "Did the answer to '<title>' work?". Shown when one of their
 * questions has had an answer for 24 hours and they haven't reported an outcome. The asker is
 * recognized by their account or, for anonymous askers, their asker cookie; nobody else sees it.
 * It disappears for good once they report any outcome (the case is closed).
 */
export async function CaseNudge() {
  const [user, tokenHash] = await Promise.all([currentUser().catch(() => null), readAskerTokenHash().catch(() => null)]);
  if (!user && !tokenHash) return null;
  const nudge = await pendingCaseNudge({ userId: user?.id ?? null, tokenHash }).catch(() => null);
  if (!nudge) return null;
  return <CaseNudgeBanner key={nudge.question_id} nudge={nudge} />;
}
