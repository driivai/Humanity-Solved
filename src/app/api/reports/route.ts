import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { identityHash } from "@/lib/crypto";
import { ipNetwork } from "@/lib/ipNetwork";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { fileReport } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";

const schema = z.object({
  target_type: z.enum(["question", "answer", "failure_note"]),
  target_id: z.string().uuid(),
  reason: z.enum(["personal_info", "spam", "harmful", "wrong_category", "other"]),
  note: z.string().trim().max(1000).optional().default(""),
});

// "Report this". Anyone can report (one report per person/IP per item), rate limited.
export async function POST(req: Request) {
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "Invalid report");
  const user = await currentUser();
  // Anonymous reporters are keyed by network (/24 IPv4, /64 IPv6), not by single address (BB-05).
  const reporterKey = user ? `user:${user.id}` : `net:${identityHash(ipNetwork(clientIp(req)), serverEnv.identityHashSecret)}`;
  const r = await fileReport({
    type: parsed.data.target_type,
    id: parsed.data.target_id,
    reason: parsed.data.reason,
    note: parsed.data.note,
    reporterKey,
    reporterUserId: user?.id ?? null,
  });
  if (!r.ok) return r.status === 429 ? tooManyRequests(r.retryAfter ?? 3600, r.message) : apiError(r.status, r.code, r.message);
  return NextResponse.json({ ok: true, hidden: r.autoHidden }, { status: 201 });
}
