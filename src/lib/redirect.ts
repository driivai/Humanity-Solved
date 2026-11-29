// Safe post-login redirect targets. Used by /login and /auth/callback.
//
// Only same-origin paths are allowed. Browsers normalize "\" to "/" and drop
// tabs/newlines in URLs, so "/\evil.com" or "/\t/evil.com" become
// "//evil.com" (another origin). We reject those inputs outright instead of
// trying to clean them, and also reject percent-encoded slashes/backslashes and
// control characters so a later decode can't turn them into the same thing.

const FALLBACK = "/";
// A fixed base for parsing: we only need to know whether `next` stays on it.
const BASE = "https://same-origin.invalid";

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ENCODED_DANGER = /%(2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i;

export function safeRedirectPath(next: string | null | undefined, origin: string = BASE): string {
  if (typeof next !== "string" || next.length === 0 || next.length > 2048) return FALLBACK;
  if (!next.startsWith("/") || next.startsWith("//")) return FALLBACK;
  if (next.includes("\\") || CONTROL_CHARS.test(next) || ENCODED_DANGER.test(next)) return FALLBACK;
  let base: URL;
  let url: URL;
  try {
    base = new URL(origin);
    url = new URL(next, base);
  } catch {
    return FALLBACK;
  }
  if (url.origin !== base.origin) return FALLBACK;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // Belt and braces: the normalized result must still be a single-slash path.
  return path.startsWith("/") && !path.startsWith("//") ? path : FALLBACK;
}
