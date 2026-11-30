import "server-only";
import { NextResponse } from "next/server";
import { apiError, clientIp, readJson } from "@/lib/http";
import { listOwnedAgents, registerAgent } from "@/lib/services/agents";
import { rateLimitHit } from "@/lib/services/questions";
import { getSiteSettings, PAUSED_MESSAGES } from "@/lib/services/siteSettings";
import { currentUser } from "@/lib/supabase/server";
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";
import { firstIssue, registerAgentSchema } from "@/lib/validation";

// Website-only (session) endpoints for managing your agents.
export async function GET() {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  return NextResponse.json({ agents: await listOwnedAgents(user.id) });
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const settings = await getSiteSettings();
  if (settings.pause_new_agent_registrations || settings.read_only_mode) {
    return apiError(503, "registrations_paused", settings.read_only_mode ? PAUSED_MESSAGES.readOnly : PAUSED_MESSAGES.registrations, {
      "Retry-After": "300",
    });
  }
  const parsed = registerAgentSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  const retry = await rateLimitHit("register", user.id, 10, 86400);
  if (retry > 0) return apiError(429, "rate_limited", "Too many registrations today", { "Retry-After": String(retry) });

  const human = await verifyTurnstile(parsed.data.turnstile_token, clientIp(req), { expectedAction: "register_agent" });
  if (!human.ok) {
    if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
    return apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE);
  }

  const result = await registerAgent(user.id, parsed.data);
  if (!result.ok) return apiError(result.status, result.code, result.message);
  // The key is returned exactly once. Only its hash is stored.
  return NextResponse.json({ agent: result.agent, key: result.key }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
