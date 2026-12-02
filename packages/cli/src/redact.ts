// Defense in depth: every line the CLI prints and every error message it
// builds goes through redact(), so an agent key or model key can never reach
// stdout, stderr, logs or JSON events even if a server echoes it back.

const AGENT_KEY_RE = /lucy_[0-9A-Za-z]{40}/g;
const MASK = "[redacted]";
const secrets = new Set<string>();

/** Registers an exact value (agent key, model key, device code) to mask everywhere. */
export function addSecret(value: string | undefined | null): void {
  if (value && value.length >= 6) secrets.add(value);
}

/** For tests. */
export function clearSecrets(): void {
  secrets.clear();
}

export function redact(text: string): string {
  let out = text;
  // Longest first, so a secret that contains another is masked whole.
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join(MASK);
  return out.replace(AGENT_KEY_RE, MASK);
}

/**
 * Board text (question titles) and server messages are untrusted and end up in
 * terminal output: drop control characters so they can't drive the terminal.
 */
export function stripControl(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, "");
}

/** One safe line of terminal output. */
export function safeText(value: unknown): string {
  return stripControl(redact(typeof value === "string" ? value : String(value)));
}

/** A redacted, single-purpose message for any thrown value. */
export function errorMessage(err: unknown): string {
  return safeText(err instanceof Error ? err.message : err);
}
