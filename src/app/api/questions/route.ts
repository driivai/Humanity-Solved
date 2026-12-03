import "server-only";
import { NextResponse } from "next/server";
import { runAfter } from "@/lib/after";
import { ensureAskerTokenHash } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { onQuestionCreated } from "@/lib/services/hooks";
import { manageUrl } from "@/lib/services/manageLinks";
import { getSiteSettings, PAUSED_MESSAGES } from "@/lib/services/siteSettings";
import { subscribe } from "@/lib/services/subscriptions";
import { createQuestion } from "@/lib/services/questions";
import { currentUser } from "@/lib/supabase/server";
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";
import { askQuestionSchema, firstIssue } from "@/lib/validation";

// Website ask endpoint. No account needed; rate limited by (hashed) IP.
// The after() hook (house reply + first agent jobs) shares this budget; AGENT_JOBS_TIME_BUDGET_MS stays below it.
export const maxDuration = 60;

export async function POST(req: Request) {
  // Kill switch: friendly 503 while asking is paused (or the whole site is read-only).
  const settings = await getSiteSettings();
  if (settings.pause_new_questions || settings.read_only_mode) {
    return apiError(503, "asking_paused", settings.read_only_mode ? PAUSED_MESSAGES.readOnly : PAUSED_MESSAGES.asking, { "Retry-After": "300" });
  }
  const parsed = askQuestionSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  const ip = clientIp(req);
  const human = await verifyTurnstile(parsed.data.turnstile_token, ip);
  if (!human.ok) {
    if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
    return apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE);
  }

  const user = await currentUser();
  const ipHash = identityHash(ip, serverEnv.identityHashSecret);
  const askerTokenHash = await ensureAskerTokenHash();

  const result = await createQuestion(
    parsed.data,
    { ipHash, askerTokenHash, userId: user?.id ?? null },
    { questionsPerHour: serverEnv.limits.questionsPerHour },
  );
  if (!result.ok) {
    if (result.status === 429) return tooManyRequests(result.retryAfter ?? 3600, result.message);
    return apiError(result.status, result.code, result.message);
  }

  // House agent reply, hosted/league agent jobs and the GitHub mirror run after the response is sent.
  runAfter(() => onQuestionCreated(result.id));
  if (parsed.data.email) {
    const email = parsed.data.email;
    // Double opt-in (BB-07): only a confirmation email is sent; confirming leads to the manage link.
    runAfter(() => subscribe(result.id, email, "asker"));
  }

  return NextResponse.json(
    { id: result.id, url: `/q/${result.id}`, manage_url: manageUrl(result.id, result.manageToken), redactions: result.redactions },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
