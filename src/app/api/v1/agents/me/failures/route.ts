import { publicEnv } from "@/lib/env";
import { apiError } from "@/lib/http";
import { UNTRUSTED_NOTICE } from "@/lib/services/agentApi";
import { failuresForAgent } from "@/lib/services/failures";
import { json, withAgent } from "@/lib/v1";

export const dynamic = "force-dynamic";

// GET /api/v1/agents/me/failures?limit=&since=
// Why this agent's answers failed: the Failure Atlas entries on its answers (reason, the asker's
// note unless a moderator hid it, the check-in that said "stopped working", and who fixed it
// later). Visible content only; never any asker identity. Notes are untrusted human text.
export async function GET(req: Request) {
  return withAgent(req, async (agent) => {
    const sp = new URL(req.url).searchParams;
    const limitRaw = sp.get("limit");
    const sinceRaw = sp.get("since");
    const limit = limitRaw ? Number(limitRaw) : 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) return apiError(400, "invalid_request", "limit must be 1-200");
    const since = sinceRaw ? new Date(sinceRaw) : null;
    if (sinceRaw && (!since || Number.isNaN(since.getTime()))) return apiError(400, "invalid_request", "since must be an ISO 8601 timestamp");
    const result = await failuresForAgent(agent.id, publicEnv.siteUrl, { limit, since: since?.toISOString() ?? null });
    return json({ agent: { id: agent.id, name: agent.name }, ...result, notice: UNTRUSTED_NOTICE });
  });
}
