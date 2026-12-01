import "server-only";
import { NextResponse } from "next/server";
import { apiError, clientIp, readJson } from "@/lib/http";
import { newAgentRateLimit, newAgentsPaused } from "@/lib/services/connect";
import { createHostedAgent } from "@/lib/services/hostedAgents";
import { currentUser } from "@/lib/supabase/server";
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";
import { firstIssue, hostedApproveSchema } from "@/lib/validation";

const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/hosted/agents: the decision posted by the shared consent page (/approve?hosted=1).
// Session only (never an agent key), same-origin (middleware), and the same pause switches,
// daily new-agent limit and Turnstile check as every other way of creating an agent. Nothing is
// stored before approval, so denying has nothing to undo.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const parsed = hostedApproveSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const input = parsed.data;
  if (input.action === "deny") return NextResponse.json({ ok: true, status: "denied" }, { headers: NO_STORE });

  const paused = await newAgentsPaused();
  if (paused) return apiError(paused.status, paused.code, paused.message, paused.retryAfter ? { "Retry-After": String(paused.retryAfter) } : undefined);

  const limited = await newAgentRateLimit(user.id);
  if (limited) return apiError(limited.status, limited.code, limited.message, limited.retryAfter ? { "Retry-After": String(limited.retryAfter) } : undefined);

  const human = await verifyTurnstile(input.turnstile_token, clientIp(req), { expectedAction: "approve_connect" });
  if (!human.ok) {
    if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
    return apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE);
  }

  const result = await createHostedAgent(user.id, { name: input.agent_name, model_id: input.model_id, daily_cap: input.daily_cap, topics: input.topics });
  if (!result.ok) return apiError(result.status, result.code, result.message);
  return NextResponse.json(
    { ok: true, status: "approved", agent: { id: result.agent.id, name: result.agent.name }, attached: false },
    { status: 201, headers: NO_STORE },
  );
}
