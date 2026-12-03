// Where sign-in links and OAuth providers send people back to. Pure: the server computes it and
// passes it to the sign-in form, so the browser's own origin (which could be a tunnel, a stale
// tab or http://localhost during a misconfigured deploy) never decides the redirect.
//
//   Vercel preview          -> https://<VERCEL_BRANCH_URL or VERCEL_URL> (the preview itself)
//   production / elsewhere  -> NEXT_PUBLIC_SITE_URL
//   deployed with a localhost NEXT_PUBLIC_SITE_URL (misconfigured) -> the Vercel production URL
//   local dev               -> NEXT_PUBLIC_SITE_URL, defaulting to http://localhost:3000
//
// Supabase only follows redirect URLs on its allow list: add the site URL and the preview
// pattern there (docs/deploy.md).

export interface AuthRedirectEnv {
  NEXT_PUBLIC_SITE_URL?: string;
  VERCEL_ENV?: string;
  VERCEL_URL?: string;
  VERCEL_BRANCH_URL?: string;
  VERCEL_PROJECT_PRODUCTION_URL?: string;
}

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i;

function https(host: string | undefined): string | null {
  const h = (host ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
  return /^[a-z0-9.-]+(:[0-9]+)?$/i.test(h) ? `https://${h}` : null;
}

function origin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

export function authRedirectBase(env: AuthRedirectEnv = process.env as AuthRedirectEnv): string {
  const deployed = env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview";
  if (env.VERCEL_ENV === "preview") {
    const preview = https(env.VERCEL_BRANCH_URL) ?? https(env.VERCEL_URL);
    if (preview) return preview;
  }
  const site = origin(env.NEXT_PUBLIC_SITE_URL);
  if (site && !(deployed && LOCAL.test(site))) return site;
  if (deployed) {
    const fallback = https(env.VERCEL_PROJECT_PRODUCTION_URL) ?? https(env.VERCEL_URL);
    if (fallback) return fallback;
  }
  return site ?? "http://localhost:3000";
}

/** The full /auth/callback URL with a same-origin `next` (already checked by safeRedirectPath). */
export function authCallbackUrl(base: string, safeNext: string): string {
  const url = new URL("/auth/callback", base);
  url.searchParams.set("next", safeNext);
  return url.href;
}
