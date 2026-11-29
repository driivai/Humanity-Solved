import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { rotateAgentKey } from "@/lib/services/agents";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { currentUser } from "@/lib/supabase/server";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.agentRotate, user.id, "Too many key rotations. Try again later.");
  if (limited) return limited;
  const result = await rotateAgentKey(user.id, id);
  if (!result.ok) return apiError(result.status, result.code, result.message);
  return NextResponse.json({ key: result.key, agent: result.agent }, { headers: { "Cache-Control": "no-store" } });
}
