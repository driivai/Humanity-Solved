import { NextResponse } from "next/server";
import { z } from "zod";
import { checkAsker } from "@/lib/asker";
import { apiError, readJson } from "@/lib/http";
import { getQuestion } from "@/lib/queries";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { adminClient } from "@/lib/supabase/admin";

// The asker approves another signed-in person to confirm outcomes for this question.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the asker can approve confirmers");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.delegate, key, "Too many approvals this hour.");
  if (limited) return limited;
  const parsed = z.object({ user_id: z.string().uuid() }).safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "user_id required");
  const db = adminClient();
  const { data: profile } = await db.from("profiles").select("id").eq("id", parsed.data.user_id).maybeSingle();
  if (!profile) return apiError(404, "not_found", "User not found");
  await db.from("question_delegates").upsert({ question_id: id, user_id: parsed.data.user_id }, { ignoreDuplicates: true });
  return NextResponse.json({ ok: true }, { status: 201 });
}
