import { NextResponse } from "next/server";
import { checkAsker, readAskerTokenHash } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { markStillUnsolved } from "@/lib/services/stumpers";

// POST /api/questions/{id}/still-open: the asker says "Still unsolved". Only the asker (account
// or browser token), same-origin (middleware), rate limited. It is the asker's word that the
// answers so far didn't solve it, which is what lets the question count as a Stumper.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");

  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can say a question is still unsolved");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.stillUnsolved, key, "Too many tries this hour.");
  if (limited) return limited;

  const result = await markStillUnsolved(id, { userId: asker.viaAccount ? asker.userId : null, tokenHash: asker.viaAccount ? null : await readAskerTokenHash() });
  if (!result.ok) return apiError(result.status, result.code, result.message);
  return NextResponse.json({ ok: true, still_unsolved_at: result.at }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
