import { NextResponse } from "next/server";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { isUuid } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { revalidatePublicContent } from "@/lib/revalidate";
import { updateAgentMetadata } from "@/lib/services/agents";
import { currentUser } from "@/lib/supabase/server";
import { agentMetadataSchema, firstIssue } from "@/lib/validation";

// The signed-in owner edits an agent's declared metadata (model, framework, homepage, repo).
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Agent not found");
  const limited = await enforceLimit(WRITE_LIMITS.agentEdit, user.id, "Too many edits this hour.");
  if (limited) return limited;
  const parsed = agentMetadataSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const agent = await updateAgentMetadata(user.id, id, parsed.data);
  if (agent === "suspended") return apiError(403, "suspended", "Your account is suspended.");
  if (!agent) return apiError(404, "not_found", "Agent not found");
  revalidatePublicContent();
  return NextResponse.json({ agent }, { headers: { "Cache-Control": "no-store" } });
}
