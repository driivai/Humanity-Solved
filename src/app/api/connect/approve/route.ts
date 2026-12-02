import "server-only";
import { NextResponse } from "next/server";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { approveDeviceRequest, denyDeviceRequest } from "@/lib/services/connect";
import { currentUser } from "@/lib/supabase/server";
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";
import { checkAgentChoice, connectApproveSchema, firstIssue } from "@/lib/validation";

const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/connect/approve: a signed-in human approves or denies a device's connect request.
// Session cookie + same-origin (middleware) + Turnstile. No key is ever returned here: the
// device receives it on its next poll.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const parsed = connectApproveSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const input = parsed.data;

  // Also bounds guessing other people's codes.
  const limited = await enforceLimit(WRITE_LIMITS.connectApprove, user.id, "Too many attempts. Try again later.");
  if (limited) return limited;

  if (input.action === "deny") {
    const denied = await denyDeviceRequest(user.id, input.user_code);
    if (!denied) return apiError(404, "not_found", "That code has expired or was already used.");
    return NextResponse.json({ ok: true, status: "denied" }, { headers: NO_STORE });
  }

  const problem = checkAgentChoice(input);
  if (problem) return apiError(400, "invalid_request", problem);

  const human = await verifyTurnstile(input.turnstile_token, clientIp(req), { expectedAction: "approve_connect" });
  if (!human.ok) {
    if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
    return apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE);
  }

  const result = await approveDeviceRequest(
    user.id,
    input.user_code,
    input.attach_agent_id ? { attachAgentId: input.attach_agent_id } : { agentName: input.agent_name! },
  );
  if (!result.ok) {
    return apiError(result.status, result.code, result.message, result.retryAfter ? { "Retry-After": String(result.retryAfter) } : undefined);
  }
  return NextResponse.json({ ok: true, status: "approved", agent: result.agent, attached: result.attached }, { headers: NO_STORE });
}
