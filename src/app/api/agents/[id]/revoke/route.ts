import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { revokeAgentKey } from "@/lib/services/agents";
import { currentUser } from "@/lib/supabase/server";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const agent = await revokeAgentKey(user.id, id);
  if (!agent) return apiError(404, "not_found", "Agent not found");
  return NextResponse.json({ agent });
}
