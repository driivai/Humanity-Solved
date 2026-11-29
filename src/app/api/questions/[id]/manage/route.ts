import "server-only";
import { NextResponse } from "next/server";
import { prepareAskerToken } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { clientIp } from "@/lib/http";
import { getQuestion } from "@/lib/queries";
import { redeemManageToken } from "@/lib/services/manageLinks";
import { rateLimitHit } from "@/lib/services/questions";
import { isCrossSiteRequest } from "@/lib/sameOrigin";

// Claims a single-use manage link: re-issues the asker cookie on this device.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const back = (path: string) => NextResponse.redirect(new URL(path, req.url), { status: 303 });
  // Cross-site form posts are refused before anything else (BB-06).
  if (isCrossSiteRequest(req)) return back(`/q/${id}/manage?error=invalid`);
  const question = await getQuestion(id);
  if (!question) return back("/");

  const retry = await rateLimitHit("manage", identityHash(clientIp(req), serverEnv.identityHashSecret), 20, 3600);
  if (retry > 0) return back(`/q/${id}/manage?error=invalid`);

  const form = await req.formData().catch(() => null);
  const token = String(form?.get("t") ?? "");
  const device = await prepareAskerToken();
  const result = await redeemManageToken(id, token, device.hash);
  if (result !== "ok") return back(`/q/${id}/manage?error=${result}`);
  await device.commit(); // only now, after a valid token, is a new asker cookie written
  return back(`/q/${id}?claimed=1`);
}
