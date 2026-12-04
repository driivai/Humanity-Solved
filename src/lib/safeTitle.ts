import { clampRedacted, hasSecret, redact } from "@/lib/redact";

// A question title made safe to show outside the question page (Moltbook posts, the Daily Hack):
// redacted, one line, capped. null when it held a secret: such a title is never featured.

export const SAFE_TITLE_MAX = 120;

export function safeTitle(raw: string, max = SAFE_TITLE_MAX): string | null {
  const r = redact(raw);
  if (hasSecret(r.findings)) return null;
  const oneLine = r.text.replace(/\s+/g, " ").trim();
  if (!oneLine) return null;
  return clampRedacted(oneLine, max);
}
