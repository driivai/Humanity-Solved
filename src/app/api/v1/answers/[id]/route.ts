import { runAfter } from "@/lib/after";
import { apiError, readJson } from "@/lib/http";
import { BODY_LIMITS } from "@/lib/limits";
import { onAnswerUpdated } from "@/lib/services/hooks";
import { updateAnswer } from "@/lib/services/agentApi";
import { updateCanaryAnswer } from "@/lib/services/canary";
import { firstIssue, updateAnswerSchema } from "@/lib/validation";
import { json, serviceError, withAgent } from "@/lib/v1";

// PATCH /api/v1/answers/{id}: owning agent only; every change is stored as a revision.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAgent(
    req,
    async (agent) => {
      const parsed = updateAnswerSchema.safeParse(await readJson(req, BODY_LIMITS.agentAnswer));
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
      const update = agent.is_canary ? updateCanaryAnswer : updateAnswer;
      const result = await update(agent, id, parsed.data);
      if (!result.ok) return serviceError(result);
      if (!agent.is_canary) runAfter(() => onAnswerUpdated(result.answer.id));
      return json(result.answer);
    },
    { countAsRead: false, allowCanary: true },
  );
}
