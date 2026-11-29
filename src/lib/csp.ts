// Content-Security-Policy for HTML pages. Built per request in middleware because
// scripts are allowed by nonce: the App Router emits per-page inline scripts
// (RSC payload), so hashes are impossible and 'unsafe-inline' would defeat the CSP.
// Edge-safe: no Node APIs.

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

export interface CspOptions {
  nonce: string;
  supabaseUrl?: string;
  /** next dev needs 'unsafe-eval' (React Refresh) and allows ws: for HMR. */
  dev?: boolean;
  /** Add upgrade-insecure-requests (only when the page itself is served over https). */
  https?: boolean;
}

function supabaseOrigins(supabaseUrl: string | undefined): string[] {
  if (!supabaseUrl) return [];
  try {
    const u = new URL(supabaseUrl);
    const ws = u.protocol === "https:" ? "wss:" : "ws:";
    return [u.origin, `${ws}//${u.host}`]; // REST/Auth over http(s), Realtime over ws(s)
  } catch {
    return [];
  }
}

export function buildCsp({ nonce, supabaseUrl, dev = false, https = !dev }: CspOptions): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // 'strict-dynamic': scripts loaded by our nonced scripts (e.g. the Turnstile loader) are trusted.
    // The host/https: entries are fallbacks for browsers without strict-dynamic and are ignored otherwise.
    "script-src": ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", TURNSTILE_ORIGIN, ...(dev ? ["'unsafe-eval'"] : [])],
    // Exception: inline styles. SSR'd style="" attributes and Turnstile's injected styles need it.
    // Style injection can't run script; script-src stays strict.
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", TURNSTILE_ORIGIN],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...supabaseOrigins(supabaseUrl), TURNSTILE_ORIGIN, ...(dev ? ["ws:"] : [])],
    "frame-src": [TURNSTILE_ORIGIN],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`);
  if (https && !dev) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

/** Strict policy for JSON/API responses: they never render or load anything. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
