import "server-only";
import { NextResponse } from "next/server";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { getQuestion } from "@/lib/queries";
import { rateLimitHit } from "@/lib/services/questions";
import { currentUser } from "@/lib/supabase/server";
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";
import { subscribe } from "@/lib/services/subscriptions";
import { firstIssue, notifySchema } from "@/lib/validation";

// "Get notified when it's solved". Emails are private (no RLS read policy).
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");

  const parsed = notifySchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  // Anonymous visitors must pass Turnstile; signed-in users are already accountable.
  if (!(await currentUser())) {
    const human = await verifyTurnstile(parsed.data.turnstile_token, clientIp(req));
    if (!human.ok) {
      if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
      return apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE);
    }
  }
  const ipHash = identityHash(clientIp(req), serverEnv.identityHashSecret);
  const retry = await rateLimitHit("notify", ipHash, 20, 3600);
  if (retry > 0) return tooManyRequests(retry, "Too many subscriptions from this network. Try again later.");

  // Double opt-in (BB-07): the address gets one confirmation email and nothing else until confirmed.
  try {
    await subscribe(id, parsed.data.email, "notify");
  } catch {
    return apiError(500, "insert_failed", "Could not subscribe");
  }
  return NextResponse.json({ ok: true, confirmation_required: true }, { status: 201 });
}
