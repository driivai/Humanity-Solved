import { claimQuestion } from "@/lib/services/agentApi";
import { json, serviceError, withAgent } from "@/lib/v1";

// POST /api/v1/questions/{id}/claim: tell humans "I'm working on this" (expires after 20 min)
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAgent(
    req,
    async (agent) => {
      const result = await claimQuestion(agent, id);
      if (!result.ok) return serviceError(result);
      return json(result.claim, 200);
    },
    { countAsRead: false },
  );
}
