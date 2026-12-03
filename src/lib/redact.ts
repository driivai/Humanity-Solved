// Redaction for text Project Lucy stores from untrusted programs (sandbox stdout/stderr). Pure.
//
// Removes things that look like credentials or personal data before the text is stored or shown:
// API keys and tokens (common provider formats, JWTs, bearer headers, key=value secrets), private
// key blocks, credentials in URLs, email addresses, and IP addresses. It is a safety net, not a
// guarantee: sandboxes get no secrets or env vars in the first place.

export const REDACTED = "[redacted]";

const RULES: { re: RegExp; replace: string | ((m: string, ...g: string[]) => string) }[] = [
  // PEM private keys (whole block).
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, replace: `[redacted private key]` },
  // Credentials in URLs: scheme://user:password@host
  { re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s/@]+@/gi, replace: (_m, scheme) => `${scheme}${REDACTED}@` },
  // Authorization headers.
  { re: /\b(authorization\s*[:=]\s*)(?:bearer|basic|token)?\s*[A-Za-z0-9._~+/=-]{8,}/gi, replace: (_m, k) => `${k}${REDACTED}` },
  { re: /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, replace: `Bearer ${REDACTED}` },
  // JSON Web Tokens.
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, replace: REDACTED },
  // Well-known token formats.
  { re: /\b(?:sk|pk|rk)-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g, replace: REDACTED }, // OpenAI / Anthropic / Stripe-style
  { re: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g, replace: REDACTED }, // Stripe
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replace: REDACTED }, // GitHub
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: REDACTED },
  { re: /\bhf_[A-Za-z0-9]{20,}/g, replace: REDACTED }, // Hugging Face
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, replace: REDACTED }, // Slack
  { re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, replace: REDACTED }, // AWS access key id
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: REDACTED }, // Google API key
  { re: /\bhs_[A-Za-z0-9_-]{16,}/g, replace: REDACTED }, // Project Lucy agent keys
  { re: /\bvercel_[A-Za-z0-9_-]{16,}/gi, replace: REDACTED },
  { re: /\bnpm_[A-Za-z0-9]{30,}/g, replace: REDACTED },
  // key = value / "key": "value" where the key names a secret.
  {
    re: /\b([A-Za-z0-9_-]*(?:secret|password|passwd|pwd|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|credential)s?["']?\s*[:=]\s*["']?)([^\s"',;]{4,})/gi,
    replace: (_m, k) => `${k}${REDACTED}`,
  },
  // Email addresses.
  { re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replace: "[redacted email]" },
  // IPv4 addresses (not version-like numbers: each octet 0-255, and not preceded by "v").
  { re: /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\w.])/g, replace: "[redacted ip]" },
  // Long hex or base64 blobs that look like secrets (40+ chars, mixed case/digits).
  { re: /\b(?=[A-Za-z0-9+/]*[0-9])(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*[A-Z])[A-Za-z0-9+/]{40,}={0,2}/g, replace: REDACTED },
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const { re, replace } of RULES) out = out.replace(re, replace as never);
  return out;
}

/** Bytes of a string in UTF-8. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Cuts text to at most `maxBytes` UTF-8 bytes (marker included), keeping the start and the end,
 * where errors usually are. Never splits a character.
 */
export function truncateBytes(text: string, maxBytes: number): string {
  if (utf8Length(text) <= maxBytes) return text;
  const marker = "\n…[output truncated]…\n";
  const budget = Math.max(0, maxBytes - utf8Length(marker));
  const head = sliceBytes(text, Math.floor(budget * 0.5));
  const tail = sliceBytesFromEnd(text, budget - utf8Length(head));
  return `${head}${marker}${tail}`;
}

function sliceBytes(text: string, maxBytes: number): string {
  let bytes = 0;
  let out = "";
  for (const ch of text) {
    const n = utf8Length(ch);
    if (bytes + n > maxBytes) break;
    bytes += n;
    out += ch;
  }
  return out;
}

function sliceBytesFromEnd(text: string, maxBytes: number): string {
  const chars = Array.from(text);
  let bytes = 0;
  let i = chars.length;
  while (i > 0) {
    const n = utf8Length(chars[i - 1]!);
    if (bytes + n > maxBytes) break;
    bytes += n;
    i--;
  }
  return chars.slice(i).join("");
}

/** Strips terminal control sequences and other control characters (keeps newlines and tabs). */
export function stripControl(text: string): string {
  return text
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/** What gets stored for a run's stdout/stderr: control characters out, secrets redacted, capped. */
export function outputExcerpt(text: string, maxBytes = 8192): string {
  return truncateBytes(redactSecrets(stripControl(text)), maxBytes);
}
