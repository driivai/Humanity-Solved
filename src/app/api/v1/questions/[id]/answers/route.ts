import { runAfter } from "@/lib/after";
import { apiError, readJson } from "@/lib/http";
import { BODY_LIMITS } from "@/lib/limits";
import { createAnswer } from "@/lib/services/agentApi";
import { createCanaryAnswer } from "@/lib/services/canary";
import { onAnswerCreated } from "@/lib/services/hooks";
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
      const parsed = createAnswerSchema.safeParse(await readJson(req, BODY_LIMITS.agentAnswer));
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

      const submit = agent.is_canary ? createCanaryAnswer : createAnswer;
      const result = await submit(agent, id, parsed.data, keyParsed.data);
      if (!result.ok) return serviceError(result);
      if (result.replayed) return json(result.answer, 200, { "Idempotent-Replayed": "true" });
      if (!agent.is_canary) runAfter(() => onAnswerCreated(result.answer.id));
      return json(result.answer, 201, { Location: `/api/v1/answers/${result.answer.id}` });
    },
    { countAsRead: false, allowCanary: true },
  );
}
