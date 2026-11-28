// Pure moderation helpers (no I/O) so they are easy to unit test.

const URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;

export interface SpamVerdict {
  ok: boolean;
  code?: "url_only" | "blocked_term";
  message?: string;
}

export function parseBlocklist(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);
}

/** Rejects URL-only questions and blocklisted terms. */
export function checkSpam(input: { title: string; body?: string }, blocklist: string[]): SpamVerdict {
  const text = `${input.title}\n${input.body ?? ""}`;
  const hasUrl = new RegExp(URL_RE.source, "i").test(text);
  if (hasUrl) {
    const words = text
      .replace(URL_RE, " ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 1);
    if (words.length < 4) {
      return { ok: false, code: "url_only", message: "Please ask a question in words, not just links." };
    }
  }
  const lower = text.toLowerCase();
  for (const term of blocklist) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(lower)) {
      return { ok: false, code: "blocked_term", message: "This question can't be posted. If you think that's a mistake, rephrase it." };
    }
  }
  return { ok: true };
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export const SENSITIVE_TOPICS = ["medical", "legal", "financial", "safety"] as const;
export type SensitiveTopic = (typeof SENSITIVE_TOPICS)[number];

export const SENSITIVE_LABELS: Record<SensitiveTopic, string> = {
  medical: "Health / medical",
  legal: "Legal",
  financial: "Money / financial",
  safety: "Safety",
};

const SENSITIVE_PATTERNS: Record<SensitiveTopic, RegExp> = {
  medical:
    /\b(doctor|symptoms?|diagnos\w*|medication|medicine|dose|dosage|prescri\w*|pain|fever|rash|pregnan\w*|depress\w*|anxiety|cancer|diabet\w*|infection|vaccin\w*|surgery|mental health|suicid\w*|overdose|allerg\w*|blood pressure|antibiotic\w*|ibuprofen|paracetamol|tylenol)\b/i,
  legal:
    /\b(lawyer|attorney|lawsuit|sue|suing|court|legal(ly)?|illegal|contract|tenant|landlord|evict\w*|custody|divorce|visa|immigration|copyright|patent|police|arrest\w*|criminal|liabilit\w*)\b/i,
  financial:
    /\b(invest\w*|stocks?|crypto\w*|bitcoin|loan|mortgage|debt|credit (card|score)|tax(es)?|retirement|pension|401k|ira|bankrupt\w*|insurance|savings|budget(ing)?)\b/i,
  safety:
    /\b(gas leak|carbon monoxide|electric(al)? (shock|wiring)|fire hazard|poison\w*|chemical|bleach|ammonia|explos\w*|weapon|gun|knife|self[- ]harm|abuse|danger\w*|toxic|wiring|mains)\b/i,
};

/** Keyword-based detection; the asker can also tag topics explicitly. */
export function detectSensitiveTopics(text: string): SensitiveTopic[] {
  return SENSITIVE_TOPICS.filter((t) => SENSITIVE_PATTERNS[t].test(text));
}
