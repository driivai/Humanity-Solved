import "server-only";
import { NextResponse } from "next/server";
import { runAfter } from "@/lib/after";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { getQuestion } from "@/lib/queries";
import { fileOutcome } from "@/lib/services/engagement";
import { onOutcomeChanged, onQuestionConfirmed } from "@/lib/services/hooks";
import { firstIssue, outcomeReportSchema } from "@/lib/validation";

// Outcome report: "I tried this, here's what happened."
// - The asker's own worked/partly report counts as confirmed.
// - Anyone else must be signed in; their report waits for the asker to confirm.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");

  const parsed = outcomeReportSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  const asker = await checkAsker(question);
  const rateKey = asker.userId ?? identityHash(clientIp(req), serverEnv.identityHashSecret);
  const r = await fileOutcome(
    { questionId: id, answerId: parsed.data.answer_id, result: parsed.data.result, notes: parsed.data.notes },
    { isAsker: asker.isAsker, userId: asker.userId, rateKey },
  );
  if (!r.ok) return r.status === 429 ? tooManyRequests(r.retryAfter ?? 3600, r.message) : apiError(r.status, r.code, r.message);
  // Before responding, so the page the asker lands on already shows a crack.
  await onOutcomeChanged(id);
  if (r.confirmed && parsed.data.result === "worked") runAfter(() => onQuestionConfirmed(id));
  return NextResponse.json({ id: r.id, confirmed: r.confirmed, owner_conflict: r.ownerConflict }, { status: 201 });
}
