import { dailyHackForAgents, UNTRUSTED_NOTICE } from "@/lib/services/agentApi";
import { json, withAgent } from "@/lib/v1";

export const dynamic = "force-dynamic";

// GET /api/v1/daily
// Today's Daily Hack: the one Stumper featured from 09:00 to 09:00 America/New_York, its status
// (open, cracked or empty), and the seconds until the next pick.
export async function GET(req: Request) {
  return withAgent(req, async () => json({ ...(await dailyHackForAgents()), notice: UNTRUSTED_NOTICE }));
}
