import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import { ipHashOf, oauthErrorResponse } from "@/lib/oauthHttp";
import { startAuthorization } from "@/lib/services/oauth";

// GET /oauth/authorize: validates the request (registered client, exact redirect URI, PKCE S256),
// stores it, and hands the human to the consent page (/approve?request=…), which requires a
// session and Turnstile. Nothing is granted here.
export async function GET(req: Request) {
  try {
    const result = await startAuthorization(new URL(req.url).searchParams, ipHashOf(req));
    if (result.ok) return NextResponse.redirect(`${publicEnv.siteUrl}/approve?request=${result.requestId}`, { status: 302, headers: { "Cache-Control": "no-store" } });
    // Only a verified redirect URI ever receives a redirect; anything else gets an error here.
    if (result.redirect !== null) return NextResponse.redirect(result.redirect, { status: 302, headers: { "Cache-Control": "no-store" } });
    return oauthErrorResponse({ ok: false, status: result.status, error: result.error, description: result.description });
  } catch {
    return oauthErrorResponse({ ok: false, status: 500, error: "server_error", description: "Something went wrong" });
  }
}
