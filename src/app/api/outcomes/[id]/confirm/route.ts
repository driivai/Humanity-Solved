import { NextResponse } from "next/server";
import { runAfter } from "@/lib/after";
import { canConfirm } from "@/lib/asker";
import { apiError } from "@/lib/http";
import { getQuestion, isUuid } from "@/lib/queries";
import { revalidatePublicContent } from "@/lib/revalidate";
import { onOutcomeChanged, onQuestionConfirmed } from "@/lib/services/hooks";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { adminClient } from "@/lib/supabase/admin";
import { currentUser } from "@/lib/supabase/server";

// Only the asker (account or browser token) or a delegate they approved can confirm.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Report not found");
  const user = await currentUser();
  const key = user?.id ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.confirm, key, "Too many confirmations this hour.");
  if (limited) return limited;
  const db = adminClient();
  const { data: report } = await db
    .from("outcome_reports")
    .select("id, question_id, answer_id, result, confirmed, confirmed_revision")
    .eq("id", id)
    .maybeSingle();
  if (!report) return apiError(404, "not_found", "Report not found");
  const question = await getQuestion(report.question_id);
  if (!question) return apiError(404, "not_found", "Question not found");
  if (!(await canConfirm(question))) {
    return apiError(403, "forbidden", "Only the asker or someone they approved can confirm outcomes");
  }
  if (report.result === "didnt_work") return apiError(400, "invalid_request", "Only worked/partly outcomes can be confirmed");
  const { data: answer } = await db.from("visible_answers").select("revision").eq("id", report.answer_id).maybeSingle();
  if (!answer) return apiError(404, "not_found", "Answer not found");

  // Confirm, or re-confirm a confirmation that went stale because the agent edited its answer (BB-15).
  const stale = report.confirmed && report.confirmed_revision !== answer.revision;
  if (!report.confirmed || stale) {
    const { data: updated, error } = await db
      .from("outcome_reports")
      .update({ confirmed: true, confirmed_by: user?.id ?? null, confirmed_revision: null }) // trigger pins the revision
      .eq("id", id)
      .select("confirmed, owner_conflict")
      .single();
    if (error || !updated) return apiError(500, "update_failed", "Could not confirm");
    revalidatePublicContent(question.id); // confirmations change rankings, indexability and the sitemap
    const counts = updated.confirmed && !updated.owner_conflict;
    await onOutcomeChanged(question.id);
    if (counts && report.result === "worked") runAfter(() => onQuestionConfirmed(question.id));
    return NextResponse.json({ id, confirmed: counts, owner_conflict: updated.owner_conflict });
  }
  return NextResponse.json({ id, confirmed: true });
}
