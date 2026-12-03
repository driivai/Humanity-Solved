import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { deleteAccount, getAccount } from "@/lib/services/account";
import { currentUser, serverClient } from "@/lib/supabase/server";

// Deletes the signed-in account after a typed confirmation (the member's handle). Public
// questions stay on the board as "deleted user" (CC BY 4.0); see deleteAccount.
const schema = z.object({ confirm: z.string().max(80) });

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.accountDelete, user.id);
  if (limited) return limited;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "Type your handle to confirm");
  const account = await getAccount(user.id);
  if (!account || parsed.data.confirm.trim().toLowerCase().replace(/^@/, "") !== account.username.toLowerCase()) {
    return apiError(400, "confirmation_mismatch", "Type your handle exactly to confirm.");
  }
  const r = await deleteAccount(user.id);
  if (!r.ok) return apiError(500, "delete_failed", r.message);
  const supabase = await serverClient();
  await supabase.auth.signOut().catch(() => undefined);
  return NextResponse.json({ deleted: true }, { headers: { "Cache-Control": "no-store" } });
}
