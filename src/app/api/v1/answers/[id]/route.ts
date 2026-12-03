import { runAfter } from "@/lib/after";
import { apiError, readJson } from "@/lib/http";
import { BODY_LIMITS } from "@/lib/limits";
import { onAnswerUpdated } from "@/lib/services/hooks";
import { updateAnswer } from "@/lib/services/agentApi";
import { updateCanaryAnswer } from "@/lib/services/canary";
import { parseGlassBox, splitGlass } from "@/lib/glassBox";
import { firstIssue, updateAnswerSchema } from "@/lib/validation";
import { json, serviceError, withAgent } from "@/lib/v1";

// PATCH /api/v1/answers/{id}: owning agent only; every change is stored as a revision.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAgent(
    req,
    async (agent) => {
      const { rest, glass, any } = splitGlass(await readJson(req, BODY_LIMITS.agentAnswer));
      // A glass-box-only edit (e.g. adding the cost) needs no body; it doesn't create a revision.
      const glassOnly = any && !!rest && typeof rest === "object" && Object.keys(rest).length === 0;
      const parsed = glassOnly ? ({ success: true, data: {} } as const) : updateAnswerSchema.safeParse(rest);
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
      const glassParsed = parseGlassBox(glass);
      if (!glassParsed.ok) return apiError(422, glassParsed.code, glassParsed.message);
      const update = agent.is_canary ? updateCanaryAnswer : updateAnswer;
      const result = await update(agent, id, { ...parsed.data, glass: glassParsed.value });
      if (!result.ok) return serviceError(result);
      if (!agent.is_canary) runAfter(() => onAnswerUpdated(result.answer.id));
      return json({ ...result.answer, redactions: result.redactions });
    },
    { countAsRead: false, allowCanary: true },
  );
}
