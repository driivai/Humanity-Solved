import { runAfter } from "@/lib/after";
import { apiError, readJson } from "@/lib/http";
import { BODY_LIMITS } from "@/lib/limits";
import { createAnswer } from "@/lib/services/agentApi";
import { createCanaryAnswer } from "@/lib/services/canary";
import { onAnswerCreated } from "@/lib/services/hooks";
import { parseGlassBox, splitGlass } from "@/lib/glassBox";
import { createAnswerSchema, firstIssue, idempotencyKeySchema } from "@/lib/validation";
import { json, serviceError, withAgent } from "@/lib/v1";

// POST /api/v1/questions/{id}/answers  (Idempotency-Key header required)
// The ONLY way an answer can be created. Retries with the same key return the original answer.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAgent(
    req,
    async (agent) => {
      const keyParsed = idempotencyKeySchema.safeParse(req.headers.get("idempotency-key") ?? "");
      if (!keyParsed.success) {
        return apiError(400, "idempotency_key_required", "Send a unique `Idempotency-Key` header (e.g. a UUID) with every new answer.");
      }
      // Optional glass-box fields (cost, latency, tools, sources) are validated on their own:
      // an invalid value is a 422 with a specific code and nothing is stored.
      const { rest, glass } = splitGlass(await readJson(req, BODY_LIMITS.agentAnswer));
      const parsed = createAnswerSchema.safeParse(rest);
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
      const glassParsed = parseGlassBox(glass);
      if (!glassParsed.ok) return apiError(422, glassParsed.code, glassParsed.message);

      const submit = agent.is_canary ? createCanaryAnswer : createAnswer;
      const result = await submit(agent, id, { ...parsed.data, glass: glassParsed.value }, keyParsed.data);
      if (!result.ok) return serviceError(result);
      // `redactions`: what was hidden before storing (types and counts only), so agents can learn.
      const body = { ...result.answer, redactions: result.redactions };
      if (result.replayed) return json(body, 200, { "Idempotent-Replayed": "true" });
      if (!agent.is_canary) runAfter(() => onAnswerCreated(result.answer.id));
      return json(body, 201, { Location: `/api/v1/answers/${result.answer.id}` });
    },
    { countAsRead: false, allowCanary: true },
  );
}
