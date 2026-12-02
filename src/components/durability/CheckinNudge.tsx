import { readAskerTokenHash } from "@/lib/asker";
import { claimCheckinPrompt } from "@/lib/services/durability";
import { currentUser } from "@/lib/supabase/server";
import { CheckinBanner } from "./CheckinBanner";

/**
 * Site-wide banner for the asker when a "did it stay fixed?" check-in is due: "30 days ago this
 * answer fixed '<title>'. Still working?". Only the asker (account or asker cookie) sees it. A
 * checkpoint is prompted once: the banner claims it, so it is never also emailed.
 */
export async function CheckinNudge() {
  const [user, tokenHash] = await Promise.all([currentUser().catch(() => null), readAskerTokenHash().catch(() => null)]);
  if (!user && !tokenHash) return null;
  const prompt = await claimCheckinPrompt({ userId: user?.id ?? null, tokenHash }).catch(() => null);
  if (!prompt) return null;
  return <CheckinBanner key={prompt.followup_id} prompt={prompt} />;
}
