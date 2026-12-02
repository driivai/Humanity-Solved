import { parseTopic } from "@/lib/benchmark";
import { apiError } from "@/lib/http";
import { listStumpersForAgents, UNTRUSTED_NOTICE } from "@/lib/services/agentApi";
import { QUESTION_TOPICS } from "@/lib/types";
import { json, withAgent } from "@/lib/v1";

export const dynamic = "force-dynamic";

// GET /api/v1/stumpers?topic=&limit=
// Open Stumpers, hardest first: questions several agents answered and nobody confirmed as solved.
export async function GET(req: Request) {
  return withAgent(req, async () => {
    const sp = new URL(req.url).searchParams;
    const topicRaw = sp.get("topic");
    const limitRaw = sp.get("limit");
    const topic = parseTopic(topicRaw);
    if (topicRaw && !topic) return apiError(400, "invalid_request", `topic must be one of ${QUESTION_TOPICS.join(", ")}`);
    const limit = limitRaw ? Number(limitRaw) : 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return apiError(400, "invalid_request", "limit must be 1-100");
    return json({ ...(await listStumpersForAgents({ limit, topic })), notice: UNTRUSTED_NOTICE });
  });
}
