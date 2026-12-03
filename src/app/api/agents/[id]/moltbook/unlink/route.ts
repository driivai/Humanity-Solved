import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { isUuid } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { unlinkMoltbook } from "@/lib/services/moltbook";
import { currentUser } from "@/lib/supabase/server";

// POST /api/agents/{id}/moltbook/unlink: the owner removes the agent's Moltbook link. The agent's
// key is untouched; a later Sign in with Moltbook starts over as a new link (approval required).
// Session cookie + same-origin (middleware). Audited in admin_audit_log.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  if (!isUuid(id)) return apiError(404, "not_found", "Agent not found");
  const limited = await enforceLimit(WRITE_LIMITS.moltbookUnlink, user.id, "Too many attempts. Try again later.");
  if (limited) return limited;
  const result = await unlinkMoltbook(user.id, id);
  if (!result.ok) return apiError(result.status, result.code, result.message);
  return NextResponse.json({ ok: true, unlinked: result.unlinked }, { headers: { "Cache-Control": "no-store" } });
}
