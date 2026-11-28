import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, readJson, tooManyRequests } from "@/lib/http";
import { changeHandle } from "@/lib/services/profile";
import { currentUser } from "@/lib/supabase/server";

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const parsed = z.object({ handle: z.string().max(60) }).safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "handle is required");
  const r = await changeHandle(user.id, parsed.data.handle);
  if (!r.ok) return r.status === 429 ? tooManyRequests(r.retryAfter ?? 86400, r.message, r.code) : apiError(r.status, r.code, r.message);
  return NextResponse.json({ username: r.username });
}
