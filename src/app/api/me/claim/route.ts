import { NextResponse } from "next/server";
import { readAskerTokenHash } from "@/lib/asker";
import { apiError } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { accountGate, claimableQuestions, claimDeviceQuestions, getAccount } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";

// Questions asked anonymously in THIS browser (the httpOnly lucy_asker cookie, or a device added
// with a manage link). The token hash is read from this request's cookie only, never from input,
// so another device's questions can't be listed or claimed.
export async function GET() {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const questions = await claimableQuestions(await readAskerTokenHash());
  return NextResponse.json(
    { count: questions.length, questions: questions.map((q) => ({ id: q.id, title: q.title, created_at: q.created_at })) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST() {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.accountClaim, user.id);
  if (limited) return limited;
  if (accountGate(await getAccount(user.id)) === "terms") return apiError(403, "terms_required", "Accept the Terms first");
  const claimed = await claimDeviceQuestions(user.id, await readAskerTokenHash());
  return NextResponse.json({ claimed }, { headers: { "Cache-Control": "no-store" } });
}
