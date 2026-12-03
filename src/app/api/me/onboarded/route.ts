import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { completeOnboarding } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";

// Finishes onboarding. Requires accepted terms and a chosen handle; topics and notifications are skippable.
export async function POST() {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.accountSettings, user.id);
  if (limited) return limited;
  const outcome = await completeOnboarding(user.id);
  if (outcome === "terms_required") return apiError(403, "terms_required", "Accept the Terms first");
  if (outcome === "handle_required") return apiError(400, "handle_required", "Pick a handle first");
  if (outcome !== "ok") return apiError(404, "not_found", "Profile not found");
  return NextResponse.json({ ok: true });
}
