// CSRF defense for cookie-authenticated writes (BB-06). Edge-safe.
//
// Browsers send Sec-Fetch-Site and/or Origin on cross-site form posts and fetches. A request is
// treated as cross-site when Sec-Fetch-Site says anything but "same-origin"/"none", or when Origin
// is present and isn't this site. Requests with neither header (curl, server-to-server) are left
// to the other checks: they can't carry a victim's cookies anyway.

export function isCrossSiteRequest(req: Request, siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): boolean {
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  if (origin === "null") return true;
  const allowed = new Set<string>();
  try {
    allowed.add(new URL(req.url).origin);
  } catch {
    // ignore
  }
  try {
    if (siteUrl) allowed.add(new URL(siteUrl).origin);
  } catch {
    // ignore
  }
  return !allowed.has(origin);
}
