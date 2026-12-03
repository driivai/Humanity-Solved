import { findPhoneNumbersInText } from "libphonenumber-js";

// Personal-information and secret redaction for everything people and agents post. It is pure
// (no server imports) because the ask box runs the same code in the browser to preview what will
// be hidden, and the server runs it again before every write, whatever the client did. The
// original text is never stored or logged. Matched values never leave this module: callers only
// get the redacted text and a count per type.
//
// It is Markdown-aware. Code fences keep their fence lines (and the content inside is still
// redacted). Link text is kept, link URLs are redacted with URL-safe tags so the link still
// parses. Detectors are tuned against false positives: years, versions, prices, SHA hashes,
// UUIDs, timestamps and order numbers in code are left alone.

export type RedactionType = "email" | "phone" | "card" | "id_number" | "iban" | "ip" | "secret";

export const REDACTION_TYPES: readonly RedactionType[] = ["phone", "email", "card", "id_number", "iban", "ip", "secret"];

export const REDACTION_TAG: Record<RedactionType, string> = {
  email: "[email removed]",
  phone: "[phone removed]",
  card: "[card number removed]",
  id_number: "[ID number removed]",
  iban: "[bank account removed]",
  ip: "[IP removed]",
  secret: "[secret removed]",
};

/** The same tags, percent-encoded, for use inside URLs (a space would break a Markdown link). */
const URL_TAG: Record<RedactionType, string> = Object.fromEntries(
  Object.entries(REDACTION_TAG).map(([k, v]) => [k, encodeURIComponent(v)]),
) as Record<RedactionType, string>;

export interface RedactionFinding {
  type: RedactionType;
  count: number;
}

export interface RedactResult {
  text: string;
  findings: RedactionFinding[];
}

type Counts = Partial<Record<RedactionType, number>>;
type Mode = "prose" | "code";
interface Match {
  start: number;
  end: number;
  type: RedactionType;
  /** Defaults to the tag for `type`. */
  replacement?: string;
}
type Render = (t: RedactionType) => string;

// ---------------------------------------------------------------------------------------------
// Placeholders: example values in docs and code ("YOUR_API_KEY", "$TOKEN", "<password>") are not
// secrets. Recognising them keeps agent answers with example code from being rejected.
// ---------------------------------------------------------------------------------------------
const PLACEHOLDER_WORD =
  /^(?:your|my|the|an?|some|example|sample|dummy|fake|test|placeholder|changeme|change_me|redacted|replace|insert|enter|secret|password|passw0rd|token|apikey|api_key|none|null|nil|undefined|true|false|string|str|number|int|bool|boolean|required|optional|env|process|os|config|settings|getenv|value|foo|bar|baz|xxx)(?![a-z0-9])/i;

export function isPlaceholder(raw: string): boolean {
  const s = raw.replace(/^["'`]+|["'`]+$/g, "");
  if (s.length < 4) return true;
  if (s.startsWith("[") || /^%5B/i.test(s)) return true; // already redacted
  if (/[$<>{}()]|\.\.\.|…|\*{3}|x{4}|X{4}|•{3}/.test(s)) return true;
  if (/^[A-Z][A-Z_]*$/.test(s) || /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(s)) return true; // an environment variable's name
  if (/^[a-z_]\w*(?:\.\w+)+$/i.test(s) && !/\d{4}/.test(s)) return true; // process.env.X, config.password
  return PLACEHOLDER_WORD.test(s);
}

const looksLikeExample = (token: string) => /example|sample|dummy|placeholder|x{6}|X{6}|0{10}/i.test(token);

// ---------------------------------------------------------------------------------------------
// Detectors. Each returns candidate matches in `s`; earlier detectors win on overlap.
// ---------------------------------------------------------------------------------------------
function all(re: RegExp, s: string, fn: (m: RegExpExecArray) => Match | Match[] | null): Match[] {
  const out: Match[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const r = fn(m);
    if (r) out.push(...(Array.isArray(r) ? r : [r]));
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
}

const SECRET_TOKEN_RES: RegExp[] = [
  // OpenAI and Anthropic (sk-, sk-proj-, sk-ant-api03-, sk-svcacct-, sk-admin-)
  /(?<![\w-])sk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g,
  // GitHub
  /(?<![\w])gh[pousr]_[A-Za-z0-9]{30,}/g,
  /(?<![\w])github_pat_[A-Za-z0-9_]{20,}/g,
  // AWS access key ids
  /(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA|AGPA|AIDA|AROA|ANPA|ANVA|APKA)[A-Z0-9]{16}(?![A-Za-z0-9])/g,
  // Stripe secret and restricted keys, webhook secrets
  /(?<![\w])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /(?<![\w])whsec_[A-Za-z0-9]{20,}/g,
  // Slack tokens
  /(?<![\w])xox[abposre]-[A-Za-z0-9-]{10,}/g,
  // Google API keys, OAuth access tokens, OAuth client secrets
  /(?<![\w-])AIza[0-9A-Za-z_-]{35}/g,
  /(?<![\w])ya29\.[0-9A-Za-z_-]{20,}/g,
  /(?<![\w])GOCSPX-[A-Za-z0-9_-]{20,}/g,
  // JWTs (this includes Supabase anon and service-role keys)
  /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  // Supabase secret keys and personal access tokens
  /(?<![\w])sb_secret_[A-Za-z0-9_-]{20,}/g,
  /(?<![\w])sbp_[a-f0-9]{40}/g,
  // Project Lucy agent keys, device codes and OAuth codes/tokens
  /(?<![\w])lucy_[0-9A-Za-z]{40}(?![0-9A-Za-z])/g,
  /(?<![\w])lucy(?:dc|ac|at|rt)_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
  // Hugging Face and npm tokens
  /(?<![\w])hf_[A-Za-z]{30,}/g,
  /(?<![\w])npm_[A-Za-z0-9]{36}/g,
  // Slack incoming-webhook paths
  /hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+/g,
];

function secretTokens(s: string): Match[] {
  return SECRET_TOKEN_RES.flatMap((re) =>
    all(re, s, (m) => (looksLikeExample(m[0]) ? null : { start: m.index, end: m.index + m[0].length, type: "secret" })),
  );
}

// password=..., "api_key": "...", DB_PASSWORD=..., Authorization: Bearer ...
const ASSIGNMENT_RE =
  /(?<![\w-])([\w.-]*?(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|secret[_-]?key|private[_-]?key|service[_-]?(?:role[_-]?)?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|token|credentials?))(["']?[ \t]*[:=][ \t]*)(["'`]?)([^\s"'`,;)}\]]+)/gi;
const AUTH_HEADER_RE = /(?<![\w-])((?:proxy-)?authorization|x-api-key|api-key)([ \t]*[:=][ \t]*["']?)((?:bearer|basic|token)[ \t]+)?([A-Za-z0-9._~+/=-]{8,})/gi;

function assignments(s: string): Match[] {
  const out = all(ASSIGNMENT_RE, s, (m) => {
    const value = m[4];
    if (isPlaceholder(value)) return null;
    // "password: string", "token: str" (types) are placeholders; so are short words in prose.
    if (!/[^A-Za-z]/.test(value) && value.length < 8) return null;
    const start = m.index + m[1].length + m[2].length + m[3].length;
    return { start, end: start + value.length, type: "secret" };
  });
  out.push(
    ...all(AUTH_HEADER_RE, s, (m) => {
      const value = m[4];
      if (isPlaceholder(value)) return null;
      const start = m.index + m[1].length + m[2].length + (m[3]?.length ?? 0);
      return { start, end: start + value.length, type: "secret" };
    }),
  );
  return out;
}

// -----------------------------------------------------------------------------
const PEM_RE =
  /-----BEGIN ((?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?)-----[\s\S]*?(?:-----END \1-----|(?=\n[ \t]*(?:```|~~~))|$)/g;

function pemBlocks(s: string): Match[] {
  return all(PEM_RE, s, (m) => ({ start: m.index, end: m.index + m[0].length, type: "secret" }));
}

// -----------------------------------------------------------------------------
const EMAIL_RE = /(?<![\w.%+-])[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9_%+-])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![\w-])/g;
const NON_PERSONAL_EMAIL_LOCAL = /^(?:git|noreply|no-reply|donotreply|do-not-reply)$/i;
const EXAMPLE_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i;

function emails(s: string): Match[] {
  return all(EMAIL_RE, s, (m) => {
    const [local, domain] = m[0].split("@");
    if (NON_PERSONAL_EMAIL_LOCAL.test(local) || EXAMPLE_DOMAIN.test(domain)) return null;
    return { start: m.index, end: m.index + m[0].length, type: "email" };
  });
}

// -----------------------------------------------------------------------------
const IBAN_RE = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}(?![A-Za-z0-9])/g;

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/ /g, "");
  if (s.length < 15 || s.length > 34 || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

function ibans(s: string): Match[] {
  return all(IBAN_RE, s, (m) => {
    // Trim a trailing space-group that is not part of the number ("... 1234 ABC" stays out).
    let text = m[0];
    while (text.length > 0 && !ibanValid(text)) {
      const cut = text.lastIndexOf(" ");
      if (cut < 0) return null;
      text = text.slice(0, cut);
    }
    return text ? { start: m.index, end: m.index + text.length, type: "iban" } : null;
  });
}

// -----------------------------------------------------------------------------
const CARD_RE = /(?<![\w.,$€£-])\d(?:[ -]?\d){12,18}(?![\w-]|[.,]\d)/g;

export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

function cards(s: string): Match[] {
  return all(CARD_RE, s, (m) => {
    const raw = m[0];
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) return null;
    // Card networks start with 2–6; this keeps millisecond timestamps (1…) and zero-padded ids out.
    if (!/^[2-6]/.test(digits) || /^(\d)\1+$/.test(digits)) return null;
    // Either no separators, or one kind of separator between groups of 4–6 digits.
    const seps = raw.match(/[ -]/g) ?? [];
    if (seps.length > 0) {
      if (new Set(seps).size > 1) return null;
      if (!raw.split(/[ -]/).every((g) => g.length >= 3 && g.length <= 6)) return null;
    }
    return luhnValid(digits) ? { start: m.index, end: m.index + raw.length, type: "card" } : null;
  });
}

// -----------------------------------------------------------------------------
const SSN_RE = /(?<![\w-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\w-])/g;
const SSN_LABELLED_RE = /\b(?:SSN|social security(?: number| no\.?)?)[ \t]*(?:#|no\.?|number)?[ \t]*[:#]?[ \t]*((?!000|666|9\d\d)\d{3}[ ]?(?!00)\d{2}[ ]?(?!0000)\d{4})(?!\d)/gi;

function ssns(s: string): Match[] {
  const out = all(SSN_RE, s, (m) => ({ start: m.index, end: m.index + m[0].length, type: "id_number" }));
  out.push(
    ...all(SSN_LABELLED_RE, s, (m) => {
      const start = m.index + m[0].length - m[1].length;
      return { start, end: start + m[1].length, type: "id_number" };
    }),
  );
  return out;
}

// -----------------------------------------------------------------------------
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_RE = new RegExp(`(?<![\\w.])${OCTET}(?:\\.${OCTET}){3}(?![\\w]|\\.\\d)`, "g");

/** Loopback, private, link-local, unspecified and netmask addresses identify nobody: kept. */
export function isPublicIpv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}

const IPV6_RE = /(?<![\w:.])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g;

export function ipv6Valid(raw: string): boolean {
  if (!/^[0-9A-Fa-f:]+$/.test(raw)) return false;
  const halves = raw.split("::");
  if (halves.length > 2) return false;
  const groups = (h: string) => (h === "" ? [] : h.split(":"));
  const parts = halves.flatMap(groups);
  if (!parts.every((g) => /^[0-9A-Fa-f]{1,4}$/.test(g))) return false;
  return halves.length === 2 ? parts.length < 8 : parts.length === 8;
}

function isPublicIpv6(raw: string): boolean {
  const s = raw.toLowerCase();
  if (/^::1?$/.test(s)) return false;
  const first = s.startsWith("::") ? 0 : parseInt(s.split(":")[0], 16);
  if ((first & 0xffc0) === 0xfe80) return false; // link-local
  if ((first & 0xfe00) === 0xfc00) return false; // unique local
  return true;
}

function ips(s: string): Match[] {
  const out = all(IPV4_RE, s, (m) => (isPublicIpv4(m[0]) ? { start: m.index, end: m.index + m[0].length, type: "ip" } : null));
  out.push(
    ...all(IPV6_RE, s, (m) => {
      const raw = m[0];
      // At least three groups with digits in them: keeps "a::b", MACs, times and C++ scopes out.
      const filled = raw.split(":").filter(Boolean);
      if (filled.length < 3 || !/\d/.test(raw) || !ipv6Valid(raw) || !isPublicIpv6(raw)) return null;
      return { start: m.index, end: m.index + raw.length, type: "ip" };
    }),
  );
  return out;
}

// -----------------------------------------------------------------------------
const PHONE_CONTEXT = /(?:phone|tel|telephone|call|text|sms|mobile|cell|whatsapp|signal|fax|contact|reach)\b[^\n]{0,20}$/i;

function phones(s: string, mode: Mode): Match[] {
  let found: ReturnType<typeof findPhoneNumbersInText>;
  try {
    found = findPhoneNumbersInText(s, "US");
  } catch {
    return [];
  }
  const out: Match[] = [];
  for (const f of found) {
    const { startsAt: start, endsAt: end } = f;
    const raw = s.slice(start, end);
    const before = s.slice(Math.max(0, start - 2), start);
    const after = s.slice(end, end + 2);
    // Glued to other characters: part of an id, hash, version, path or price.
    if (/[\w./#$€£@-]$/.test(before) && !/\($/.test(before)) continue;
    if (/^[\w/@]/.test(after) || /^[.,-]\d/.test(after)) continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) continue; // a date
    const plus = raw.startsWith("+");
    const separated = /[\s().-]/.test(raw);
    const context = PHONE_CONTEXT.test(s.slice(Math.max(0, start - 40), start));
    // In code, digit runs are usually ids: only clearly formatted numbers count there.
    const ok = mode === "code" ? plus || /^\(\d{3}\)\s?\d{3}-\d{4}$/.test(raw) || context : plus || separated || context;
    if (ok) out.push({ start, end, type: "phone" });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// URLs: credentials and secret query parameters are replaced inside the URL with URL-safe tags,
// so a Markdown link keeps working. Nothing else inside a URL (ids in paths) is touched, apart
// from emails, IPs and known secret token formats.
// ---------------------------------------------------------------------------------------------
const URL_RE = /(?:\bhttps?:\/\/|\bmailto:)[^\s<>"'`\])]+/gi;
const SECRET_PARAM =
  /^(?:token|access_token|refresh_token|id_token|auth_token|key|api_key|apikey|api-key|secret|client_secret|password|passwd|pwd|sig|signature|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|auth|authorization|jwt)$/i;

function safeDecode(v: string) {
  try {
    return decodeURIComponent(v.replace(/\+/g, " "));
  } catch {
    return v;
  }
}

function redactUrl(url: string, counts: Counts): string {
  let out = url.replace(/^(https?:\/\/)([^/?#@\s:]+):([^/?#@\s]+)@/i, (m, scheme: string, user: string, pass: string) => {
    if (isPlaceholder(safeDecode(pass))) return m;
    bump(counts, "secret");
    return `${scheme}${user}:${URL_TAG.secret}@`;
  });
  out = out.replace(/([?&#;])([^=&#\s]+)=([^&#\s]*)/g, (m, sep: string, name: string, value: string) => {
    if (!value || !SECRET_PARAM.test(safeDecode(name)) || isPlaceholder(safeDecode(value))) return m;
    bump(counts, "secret");
    return `${sep}${name}=${URL_TAG.secret}`;
  });
  return applyMatches(out, [secretTokens(out), emails(out), ips(out)], (t) => URL_TAG[t], counts);
}

function urls(s: string, counts: Counts): Match[] {
  return all(URL_RE, s, (m) => {
    // Trailing sentence punctuation is not part of the URL.
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    return { start: m.index, end: m.index + raw.length, type: "secret", replacement: redactUrl(raw, counts) };
  });
}

// ---------------------------------------------------------------------------------------------
function bump(counts: Counts, t: RedactionType, n = 1) {
  counts[t] = (counts[t] ?? 0) + n;
}

/** Applies non-overlapping matches; earlier groups win. URL matches carry their own replacement. */
function applyMatches(s: string, groups: Match[][], render: Render, counts: Counts): string {
  const taken: Match[] = [];
  const overlaps = (m: Match) => taken.some((t) => m.start < t.end && t.start < m.end);
  for (const group of groups) {
    for (const m of [...group].sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (m.end > m.start && !overlaps(m)) taken.push(m);
    }
  }
  if (taken.length === 0) return s;
  taken.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const m of taken) {
    out += s.slice(at, m.start);
    if (m.replacement !== undefined) out += m.replacement;
    else {
      out += render(m.type);
      bump(counts, m.type);
    }
    at = m.end;
  }
  return out + s.slice(at);
}

function redactSegment(s: string, mode: Mode, counts: Counts): string {
  if (!s) return s;
  const urlCounts: Counts = {};
  const groups = [urls(s, urlCounts), secretTokens(s), assignments(s), emails(s), ibans(s), cards(s), ssns(s), ips(s), phones(s, mode)];
  const out = applyMatches(s, groups, (t) => REDACTION_TAG[t], counts);
  // URL findings count only for URLs that were kept (they always are: URLs never overlap others).
  for (const [k, v] of Object.entries(urlCounts)) bump(counts, k as RedactionType, v ?? 0);
  return out;
}

/** Inline code spans are redacted in "code" mode (stricter about digit runs), the rest as prose. */
function redactProse(s: string, counts: Counts): string {
  let out = "";
  let at = 0;
  const re = /(`+)([\s\S]*?[^`])\1(?!`)/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    out += redactSegment(s.slice(at, m.index), "prose", counts);
    out += m[1] + redactSegment(m[2], "code", counts) + m[1];
    at = m.index + m[0].length;
  }
  return out + redactSegment(s.slice(at), "prose", counts);
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const CLOSING_FENCE_RE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/;

/**
 * Redacts personal information and secrets. Returns the redacted text and a count per type.
 * Idempotent: redacting redacted text finds nothing more.
 */
export function redact(input: string | null | undefined): RedactResult {
  const text = input ?? "";
  if (!text) return { text, findings: [] };
  const counts: Counts = {};
  // Private-key blocks span lines (and may sit inside a fence): handled first, on the whole text.
  const pemFree = applyMatches(text, [pemBlocks(text)], (t) => REDACTION_TAG[t], counts);

  const lines = pemFree.split("\n");
  const out: string[] = [];
  let prose: string[] = [];
  let code: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  const flushProse = () => {
    if (prose.length) out.push(redactProse(prose.join("\n"), counts));
    prose = [];
  };
  const flushCode = () => {
    if (code.length) out.push(redactSegment(code.join("\n"), "code", counts));
    code = [];
  };
  for (const line of lines) {
    const m = FENCE_RE.exec(line);
    if (!fence) {
      if (m) {
        flushProse();
        fence = { ch: m[1][0], len: m[1].length };
        out.push(line); // the opening fence line (with its info string) is kept as is
      } else prose.push(line);
    } else if (m && m[1][0] === fence.ch && m[1].length >= fence.len && CLOSING_FENCE_RE.test(line)) {
      flushCode();
      fence = null;
      out.push(line); // the closing fence line
    } else code.push(line);
  }
  flushProse();
  flushCode();
  return { text: out.join("\n"), findings: toFindings(counts) };
}

function toFindings(counts: Counts): RedactionFinding[] {
  return REDACTION_TYPES.filter((t) => (counts[t] ?? 0) > 0).map((t) => ({ type: t, count: counts[t]! }));
}

/** Sums findings from several fields into one list (stable type order). */
export function mergeFindings(...lists: RedactionFinding[][]): RedactionFinding[] {
  const counts: Counts = {};
  for (const l of lists) for (const f of l) bump(counts, f.type, f.count);
  return toFindings(counts);
}

export const hasSecret = (findings: RedactionFinding[]) => findings.some((f) => f.type === "secret" && f.count > 0);

/** Redacts several string fields of an object; others are returned unchanged. */
export function redactFields<T extends Record<string, unknown>>(obj: T, keys: readonly (keyof T)[]): { value: T; findings: RedactionFinding[] } {
  const value = { ...obj };
  const lists: RedactionFinding[][] = [];
  for (const k of keys) {
    const v = obj[k];
    if (typeof v !== "string") continue;
    const r = redact(v);
    (value as Record<string, unknown>)[k as string] = r.text;
    lists.push(r.findings);
  }
  return { value, findings: mergeFindings(...lists) };
}

const NOUN: Record<RedactionType, [string, string]> = {
  email: ["email", "emails"],
  phone: ["phone number", "phone numbers"],
  card: ["card number", "card numbers"],
  id_number: ["ID number", "ID numbers"],
  iban: ["bank account number", "bank account numbers"],
  ip: ["IP address", "IP addresses"],
  secret: ["password or key", "passwords or keys"],
};

/** "1 phone number and 1 email", in a stable order. Empty string for no findings. */
export function describeFindings(findings: RedactionFinding[]): string {
  const parts = findings.filter((f) => f.count > 0).map((f) => `${f.count} ${NOUN[f.type][f.count === 1 ? 0 : 1]}`);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * Tags can be longer than what they replace. Keeps redacted text within a column's limit without
 * leaving half a tag at the end.
 */
export function clampRedacted(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = s.slice(0, max);
  const open = out.lastIndexOf("[");
  if (open >= 0 && out.indexOf("]", open) < 0 && max - open < 40) out = out.slice(0, open);
  return out.trimEnd();
}

/** Redacts and clamps in one step. */
export function redactWithin(input: string | null | undefined, max: number): RedactResult {
  const r = redact(input);
  return { text: clampRedacted(r.text, max), findings: r.findings };
}

/**
 * The question redaction, shared by the ask box preview (browser) and question create (server),
 * so the preview always matches what the server will store.
 */
export function redactQuestionText(title: string, body: string): { title: string; body: string; findings: RedactionFinding[] } {
  const t = redactWithin(title, 200);
  const b = redactWithin(body, 10000);
  return { title: t.text, body: b.text, findings: mergeFindings(t.findings, b.findings) };
}
