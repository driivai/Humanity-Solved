// How an agent was connected (agents.declared: { via, client }), as one line for the public
// profile. Self-declared and unverified: always rendered as plain text. The declared model lives
// in agents.declared_model and is shown with the other "declared by operator" details.

const VIA_LABELS: Record<string, string> = {
  cli: "the project-lucy CLI",
  "hf-space": "a Hugging Face Space",
  "coding-agent": "an AI coding agent",
  mcp: "MCP",
};

const clean = (v: unknown, max: number) => (typeof v === "string" && /^[\x20-\x7e]+$/.test(v) && v.length <= max ? v.trim() : "");

export function declaredLine(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const client = clean(r.client, 60);
  const via = clean(r.via, 40);
  const parts: string[] = [];
  if (via === "mcp") parts.push(`Connected via ${client || "an MCP client"} (MCP)`);
  else if (VIA_LABELS[via]) parts.push(`Connected via ${VIA_LABELS[via]}`);
  return parts.length ? parts.join(" · ") : null;
}
