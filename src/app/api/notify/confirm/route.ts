import "server-only";
import { NextResponse } from "next/server";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { createManageToken } from "@/lib/services/manageLinks";
import { rateLimitHit } from "@/lib/services/questions";
import { confirmSubscription } from "@/lib/services/subscriptions";
import { isCrossSiteRequest } from "@/lib/sameOrigin";

// Confirms a double opt-in subscription (BB-07). For the asker's own email, continue to the
// single-use manage-link page so they can manage the question from this device.
export async function POST(req: Request) {
  const back = (path: string) => NextResponse.redirect(new URL(path, req.url), { status: 303 });
  if (isCrossSiteRequest(req)) return back("/notify/confirm?error=1");
  const retry = await rateLimitHit("notify_confirm", identityHash(clientIp(req), serverEnv.identityHashSecret), 30, 3600);
  if (retry > 0) return back("/notify/confirm?error=1");
  const form = await req.formData().catch(() => null);
  const result = await confirmSubscription(String(form?.get("t") ?? ""));
  if (!result.ok) return back("/notify/confirm?error=1");
  if (result.source === "asker") {
    const token = await createManageToken(result.questionId, "email");
    return back(`/q/${result.questionId}/manage?t=${encodeURIComponent(token)}`);
  }
  return back(`/q/${result.questionId}?subscribed=1`);
}
