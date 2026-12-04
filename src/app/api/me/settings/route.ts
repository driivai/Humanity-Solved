import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { accountGate, getAccount, updateSettings } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";
import { QUESTION_TOPICS } from "@/lib/types";

// Topics, notification choices, show_agents and the Problem Twins opt-in (findable_by_twins). Handles change through /api/profile/handle.
const schema = z
  .object({
    topics: z.array(z.enum(QUESTION_TOPICS)).max(QUESTION_TOPICS.length).optional(),
    notify_answers: z.boolean().optional(),
    notify_checkins: z.boolean().optional(),
    notify_digest: z.boolean().optional(),
    show_agents: z.boolean().optional(),
    findable_by_twins: z.boolean().optional(),
  })
  .strict();

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.accountSettings, user.id);
  if (limited) return limited;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "Unknown setting or invalid value");
  if (accountGate(await getAccount(user.id)) === "terms") return apiError(403, "terms_required", "Accept the Terms first");
  const ok = await updateSettings(user.id, parsed.data);
  if (!ok) return apiError(404, "not_found", "Profile not found");
  return NextResponse.json({ ok: true });
}
