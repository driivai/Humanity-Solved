import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { acceptTerms } from "@/lib/services/account";
import { currentUser, serverClient } from "@/lib/supabase/server";

// First-sign-in gate. Accepting records terms_accepted_at, terms_version and age_confirmed_at
// (no birthdate). Declining signs the person out; nothing is recorded.
const schema = z.object({ accept: z.boolean(), age_confirmed: z.boolean().optional() });

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.accountTerms, user.id);
  if (limited) return limited;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "accept is required");
  if (!parsed.data.accept || parsed.data.age_confirmed !== true) {
    const supabase = await serverClient();
    await supabase.auth.signOut();
    return NextResponse.json({ signed_out: true }, { headers: { "Cache-Control": "no-store" } });
  }
  const ok = await acceptTerms(user.id);
  if (!ok) return apiError(404, "not_found", "Profile not found");
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
