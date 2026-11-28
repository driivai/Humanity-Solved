import "server-only";
import { processMirrorJobs } from "@/lib/services/githubMirror";
import { sweepHouseAgent } from "@/lib/services/houseAgent";
import { adminClient } from "@/lib/supabase/admin";

/** One scheduled job: house-agent retries, GitHub mirror retries, rate_events cleanup. */
export async function runSweep() {
  const [house, mirror, cleanup] = await Promise.allSettled([
    sweepHouseAgent(5),
    processMirrorJobs({ limit: 50 }),
    adminClient().rpc("cleanup_rate_events", { p_older_than_hours: 24 }),
  ]);
  const settled = <T,>(r: PromiseSettledResult<T>) => (r.status === "fulfilled" ? r.value : { error: String(r.reason) });
  const c = settled(cleanup) as { data?: number; error?: unknown };
  return {
    house: settled(house),
    mirror: settled(mirror),
    rate_events_removed: typeof c.data === "number" ? c.data : null,
  };
}
