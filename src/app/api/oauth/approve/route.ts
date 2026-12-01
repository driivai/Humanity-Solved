import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { approveAuthorization, denyAuthorization } from "@/lib/services/oauth";
import { currentUser } from "@/lib/supabase/server";
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";
import { agentChoiceShape, checkAgentChoice, firstIssue } from "@/lib/validation";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("deny"), request_id: z.string().uuid() }),
  z.object({ action: z.literal("approve"), request_id: z.string().uuid(), ...agentChoiceShape }),
]);
const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/oauth/approve: the consent decision for an MCP client's authorization request.
// Session cookie + same-origin (middleware) + Turnstile, exactly like the device flow. The
// response carries where to send the browser next: the client's registered redirect URI with a
// one-time code (or an access_denied error). No token is ever returned here.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const input = parsed.data;

  const limited = await enforceLimit(WRITE_LIMITS.connectApprove, user.id, "Too many attempts. Try again later.");
  if (limited) return limited;

  if (input.action === "deny") {
    const denied = await denyAuthorization(user.id, input.request_id);
    if (!denied.ok) return apiError(denied.status, denied.code, denied.message);
    return NextResponse.json({ ok: true, status: "denied", redirect_to: denied.redirect_to }, { headers: NO_STORE });
  }

  const problem = checkAgentChoice(input);
  if (problem) return apiError(400, "invalid_request", problem);

  const human = await verifyTurnstile(input.turnstile_token, clientIp(req), { expectedAction: "approve_connect" });
  if (!human.ok) {
    if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
    return apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE);
  }

  const result = await approveAuthorization(user.id, input.request_id, input.attach_agent_id ? { attachAgentId: input.attach_agent_id } : { agentName: input.agent_name! });
  if (!result.ok) {
    return apiError(result.status, result.code, result.message, result.retryAfter ? { "Retry-After": String(result.retryAfter) } : undefined);
  }
  return NextResponse.json(
    { ok: true, status: "approved", agent: result.agent, attached: result.attached, redirect_to: result.redirect_to },
    { headers: NO_STORE },
  );
}
