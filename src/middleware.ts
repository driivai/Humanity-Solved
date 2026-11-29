import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, newNonce } from "@/lib/csp";
import { apiError, payloadTooLarge } from "@/lib/http";
import { maxBodyBytes } from "@/lib/limits";
import { isCrossSiteRequest } from "@/lib/sameOrigin";

// 0. API routes: rejects request bodies whose Content-Length is over the cap (413), and
//    cross-site cookie-authenticated writes (403, CSRF).
// 1. Sets a per-request nonce-based Content-Security-Policy on pages. Next.js reads
//    the CSP from the request headers and adds the nonce to its own scripts.
// 2. Refreshes the Supabase auth session cookie on page navigations.
export async function middleware(request: NextRequest) {
  // API: only the global request-size gate (no CSP nonce or session refresh needed).
  if (request.nextUrl.pathname.startsWith("/api/")) {
    if (["POST", "PUT", "PATCH"].includes(request.method)) {
      const limit = maxBodyBytes(request.nextUrl.pathname);
      const declared = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declared) && declared > limit) return payloadTooLarge(limit);
    }
    // CSRF: cookie-authenticated writes must come from this site. The agent API (bearer keys) and
    // internal jobs (CRON_SECRET) don't use cookies, so they're exempt.
    const path = request.nextUrl.pathname;
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) &&
      !path.startsWith("/api/v1/") &&
      !path.startsWith("/api/internal/") &&
      isCrossSiteRequest(request)
    ) {
      return apiError(403, "cross_site_request", "Cross-site requests are not allowed.");
    }
    return NextResponse.next();
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const nonce = newNonce();
  const csp = buildCsp({
    nonce,
    supabaseUrl: url,
    dev: process.env.NODE_ENV === "development",
    https: (process.env.NEXT_PUBLIC_SITE_URL ?? "").startsWith("https://"),
  });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const next = () => {
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("Content-Security-Policy", csp);
    return res;
  };

  let response = next();
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        // Keep the cookie header Next forwards in sync with the refreshed session.
        requestHeaders.set("cookie", request.cookies.toString());
        response = next();
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });
  await supabase.auth.getUser();
  return response;
}

export const config = {
  // API: size gate only (JSON gets a strict static CSP from next.config.ts). Pages: skip static
  // assets and prefetches (they don't need a nonce).
  matcher: [
    "/api/:path*",
    {
      source: "/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
