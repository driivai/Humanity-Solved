import { NextResponse } from "next/server";
import { redactWithin } from "@/lib/redact";
import { checkAsker } from "@/lib/asker";
import { apiError, readJson } from "@/lib/http";
import { getQuestion } from "@/lib/queries";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { revalidateQuestionPage } from "@/lib/revalidate";
import { adminClient } from "@/lib/supabase/admin";
import { firstIssue, followupSchema } from "@/lib/validation";

const MAX_FOLLOWUPS_PER_QUESTION = 10;

// Only the asker (account or browser token) can add follow-up context.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");

  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can add follow-up context");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.followup, key, "Too many follow-ups this hour.");
  if (limited) return limited;

  const parsed = followupSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  // A question can carry at most this many follow-ups: every agent that reads it receives all of them (BB-09).
  const { count } = await adminClient().from("question_followups").select("id", { count: "exact", head: true }).eq("question_id", id);
  if ((count ?? 0) >= MAX_FOLLOWUPS_PER_QUESTION) {
    return apiError(409, "followup_limit", `A question can have at most ${MAX_FOLLOWUPS_PER_QUESTION} follow-ups.`);
  }

  // Personal information is replaced before storing (the asker is never blocked).
  const redacted = redactWithin(parsed.data.body, 5000);
  const { data, error } = await adminClient()
    .from("question_followups")
    .insert({ question_id: id, body: redacted.text })
    .select("id, body, created_at")
    .single();
  if (error) return apiError(500, "insert_failed", "Could not save follow-up");
  revalidateQuestionPage(id);
  return NextResponse.json({ ...data, redactions: redacted.findings }, { status: 201 });
}
