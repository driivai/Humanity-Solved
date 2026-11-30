import "server-only";
import { processMirrorJobs } from "@/lib/services/githubMirror";
import { sweepHouseAgent } from "@/lib/services/houseAgent";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { adminClient } from "@/lib/supabase/admin";

/**
 * One scheduled job: house-agent retries, GitHub mirror retries, rate_events cleanup.
 * In read-only mode only the cleanup runs. Each run is recorded in system_status ("sweep")
 * for the admin overview.
 */
export async function runSweep() {
  const settings = await getSiteSettings();
  const readOnly = settings.read_only_mode;
  const skipped = { skipped: "read_only_mode" };
  const [house, mirror, cleanup] = await Promise.allSettled([
    readOnly || settings.pause_house_agent ? Promise.resolve({ skipped: readOnly ? "read_only_mode" : "pause_house_agent" }) : sweepHouseAgent(5),
    readOnly ? Promise.resolve(skipped) : processMirrorJobs({ limit: 50 }),
    adminClient().rpc("cleanup_rate_events", { p_older_than_hours: 24 }),
  ]);
  const settled = <T,>(r: PromiseSettledResult<T>) => (r.status === "fulfilled" ? r.value : { error: String(r.reason) });
  const c = settled(cleanup) as { data?: number; error?: unknown };
  const result = {
    house: settled(house),
    mirror: settled(mirror),
    rate_events_removed: typeof c.data === "number" ? c.data : null,
  };
  const ranAt = new Date().toISOString();
  await adminClient()
    .from("system_status")
    .upsert({ key: "sweep", value: { ran_at: ranAt, mode: readOnly ? "read_only" : "normal", rate_events_removed: result.rate_events_removed }, updated_at: ranAt })
    .then(
      () => undefined,
      () => undefined,
    );
  return result;
}
