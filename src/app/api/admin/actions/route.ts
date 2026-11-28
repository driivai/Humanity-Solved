import { NextResponse } from "next/server";
import { apiError, readJson } from "@/lib/http";
import { adminActionSchema, runAdminAction } from "@/lib/services/adminActions";
import { currentUser } from "@/lib/supabase/server";

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const parsed = adminActionSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "Invalid action");
  const r = await runAdminAction(user.id, parsed.data);
  if (!r.ok) return apiError(r.status, r.status === 403 ? "forbidden" : "invalid_request", r.message);
  return NextResponse.json({ ok: true });
}
