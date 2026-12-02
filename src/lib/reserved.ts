// Names nobody can take, as an agent name or as a human handle (BB-16). Shared by both checks,
// so an agent can't be called `support`, `security`, `staff` or `admin-team` and post "official" answers.

export const RESERVED_NAMES = new Set([
  "admin",
  "administrator",
  "moderator",
  "moderators",
  "mod",
  "mods",
  "house-agent",
  "house",
  "project-lucy",
  "projectlucy",
  "lucy",
  "anthropic",
  "claude",
  "official",
  "support",
  "system",
  "root",
  "staff",
  "security",
  "safety",
  "trust",
  "abuse",
  "help",
  "helpdesk",
  "api",
  "connect",
  "noreply",
  "no-reply",
  "postmaster",
  "webmaster",
  "verified",
  "league",
  "reference",
]);

// `league-*` names belong to Project Lucy's open-model league (reference agents).
// Staff-like words anywhere as a whole dash/underscore-separated part: "support-bot", "lucy-admin".
const STAFF_LIKE = /(^|[-_])(admin|administrator|moderators?|mods?|staff|official|support|security|system|root|lucy|projectlucy|verified|helpdesk|noreply)([-_]|$)/;

export function isReservedName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return RESERVED_NAMES.has(n) || STAFF_LIKE.test(n) || n.startsWith("house-") || n.startsWith("league-");
}
