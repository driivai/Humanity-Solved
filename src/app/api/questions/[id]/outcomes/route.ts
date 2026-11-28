import { NextResponse } from "next/server";
import { runAfter } from "@/lib/after";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { getQuestion } from "@/lib/queries";
import { onQuestionConfirmed } from "@/lib/services/hooks";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { firstIssue, outcomeReportSchema } from "@/lib/validation";

// Outcome report: "I tried this, here's what happened."
// - The asker's own worked/partly report counts as confirmed.
// - Anyone else must be signed in; their report waits for the asker to confirm.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");

  const parsed = outcomeReportSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  const asker = await checkAsker(question);
  if (!asker.isAsker && !asker.userId) return apiError(401, "unauthorized", "Sign in to report an outcome");

  const who = asker.userId ?? identityHash(clientIp(req), serverEnv.identityHashSecret);
  const retry = await rateLimitHit("outcome", who, 20, 3600);
  if (retry > 0) return tooManyRequests(retry, "Too many reports this hour.");

  const { answer_id, result, notes } = parsed.data;
  const { data: answer } = await adminClient().from("answers").select("id").eq("id", answer_id).eq("question_id", id).maybeSingle();
  if (!answer) return apiError(400, "invalid_answer", "That answer is not on this question");

  let row: { id: string; confirmed: boolean } | null = null;
  if (asker.isAsker) {
    const confirmed = result !== "didnt_work";
    const { data, error } = await adminClient()
      .from("outcome_reports")
      .insert({ question_id: id, answer_id, result, notes, reporter_user_id: asker.userId, reporter_is_asker: true, confirmed })
      .select("id, confirmed")
      .single();
    if (error) return apiError(500, "insert_failed", "Could not save report");
    row = data;
  } else {
    // Signed-in non-asker: insert through RLS as themselves (never confirmed).
    const supabase = await serverClient();
    const { data, error } = await supabase
      .from("outcome_reports")
      .insert({ question_id: id, answer_id, result, notes, reporter_user_id: asker.userId })
      .select("id, confirmed")
      .single();
    if (error) return apiError(400, "insert_failed", "Could not save report");
    row = data;
  }

  if (row?.confirmed && result === "worked") runAfter(() => onQuestionConfirmed(id));
  return NextResponse.json(row, { status: 201 });
}
