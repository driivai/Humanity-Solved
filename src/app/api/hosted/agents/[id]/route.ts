import "server-only";
import { NextResponse } from "next/server";
import { apiError, readJson } from "@/lib/http";
import { isUuid } from "@/lib/queries";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { getHostedSettings, updateHostedAgent } from "@/lib/services/hostedAgents";
import { currentUser } from "@/lib/supabase/server";
import { firstIssue, hostedAgentActionSchema } from "@/lib/validation";

// Owner controls for a hosted agent (pause/resume, model, daily cap, topics, disconnect HF).
// Only the owner: anyone else gets 404, like an unknown agent.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const settings = isUuid(id) ? await getHostedSettings(user.id, id) : null;
  if (!settings) return apiError(404, "not_found", "Agent not found");
  return NextResponse.json({ settings }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  if (!isUuid(id)) return apiError(404, "not_found", "Agent not found");
  const limited = await enforceLimit(WRITE_LIMITS.hostedAgentSettings, user.id);
  if (limited) return limited;
  const parsed = hostedAgentActionSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const result = await updateHostedAgent(user.id, id, parsed.data);
  if (!result.ok) return apiError(result.status, result.code, result.message);
  return NextResponse.json({ settings: result.settings }, { headers: { "Cache-Control": "no-store" } });
}
