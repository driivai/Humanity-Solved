import { NextResponse } from "next/server";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion, isUuid } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { isSuspended, SUSPENDED_ERROR } from "@/lib/services/moderation";
import { answerCheckin, checkinQuestionId } from "@/lib/services/durability";
import { onOutcomeChanged } from "@/lib/services/hooks";
import { checkinAnswerSchema, firstIssue } from "@/lib/validation";

// POST /api/checkins/{id} { result: still_working | partly | stopped_working }
// "Did it stay fixed?": only the asker (account or asker cookie), same-origin (middleware), rate
// limited, once per check-in, while it is due and not expired.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Check-in not found");
  const parsed = checkinAnswerSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  const questionId = await checkinQuestionId(id);
  const question = questionId ? await getQuestion(questionId) : null;
  if (!question) return apiError(404, "not_found", "Check-in not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can answer this check-in");
  if (asker.userId && (await isSuspended(asker.userId))) return apiError(403, SUSPENDED_ERROR.code, SUSPENDED_ERROR.message);
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.checkin, key, "Too many check-ins this hour.");
  if (limited) return limited;

  const r = await answerCheckin(id, parsed.data.result);
  if (!r.ok) return apiError(r.status, r.code, r.message);
  // "Stopped working" can put the question back on the Stumper wall (and void a crack).
  await onOutcomeChanged(r.questionId);
  return NextResponse.json(
    { id, result: parsed.data.result, checkpoint_days: r.checkpointDays, ask_failure_reason: r.askFailureReason },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
