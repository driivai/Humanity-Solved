// OAuth 2.1 / MCP authorization metadata and request rules. Pure and edge-safe: used by the
// routes, the consent page and tests.

export const OAUTH_SCOPE = "agent:answer";
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days, renewed on every rotation
export const AUTH_CODE_TTL_SECONDS = 120;
export const AUTHORIZATION_TTL_SECONDS = 600;
export const OAUTH_MAX_PENDING_PER_IP = 10;

export const mcpUrl = (site: string) => `${site}/mcp`;

/** RFC 9728: tells an MCP client which authorization server protects /mcp. */
export function protectedResourceMetadata(site: string) {
  return {
    resource: mcpUrl(site),
    authorization_servers: [site],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Project Lucy",
    resource_documentation: `${site}/docs/agents`,
  };
}

/** RFC 8414. Public clients only, PKCE S256 only, authorization code + rotating refresh tokens. */
export function authorizationServerMetadata(site: string) {
  return {
    issuer: site,
    authorization_endpoint: `${site}/oauth/authorize`,
    token_endpoint: `${site}/oauth/token`,
    registration_endpoint: `${site}/oauth/register`,
    revocation_endpoint: `${site}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [OAUTH_SCOPE],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${site}/docs/agents`,
  };
}

export function wwwAuthenticate(site: string, error?: "invalid_token" | "insufficient_scope", description?: string): string {
  const parts = [`Bearer realm="project-lucy"`, `resource_metadata="${site}/.well-known/oauth-protected-resource/mcp"`, `scope="${OAUTH_SCOPE}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description.replace(/["\\]/g, "")}"`);
  return parts.join(", ");
}

// Schemes that must never be a redirect target: they run script or read local data in a browser.
const FORBIDDEN_SCHEMES = new Set(["javascript", "data", "vbscript", "file", "blob", "about", "view-source", "filesystem", "chrome", "resource", "jar", "ws", "wss", "ftp", "mailto", "tel", "sms"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A redirect URI a client may register: https anywhere, http only on loopback (native apps,
 * RFC 8252), or an app's own scheme (e.g. cursor://). No fragments, no credentials.
 */
export function isAllowedRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000 || /[\u0000-\u0020\u007f]/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (url.hash || value.includes("#") || url.username || url.password) return false;
  if (scheme === "https") return url.hostname.length > 0;
  if (scheme === "http") return LOOPBACK_HOSTS.has(url.hostname);
  return /^[a-z][a-z0-9+.-]{1,40}$/.test(scheme) && !FORBIDDEN_SCHEMES.has(scheme);
}

// ---------------------------------------------------------------------------
// Who a client really is: its redirect target, not its name
// ---------------------------------------------------------------------------
// Dynamic registration lets any app call itself anything ("Claude"). The one thing a client
// can't fake is where the browser goes after approval, because that is where the authorization
// code is delivered. So the consent page leads with that address, and only a redirect target on
// this short list is shown without an "Unverified app" badge.

/** https redirect hosts of known MCP clients, from their own connector documentation. Exact hosts, no subdomain matching. */
export const VERIFIED_REDIRECT_HOSTS: Readonly<Record<string, string>> = {
  "claude.ai": "Claude",
  "claude.com": "Claude",
  "chatgpt.com": "ChatGPT",
  "vscode.dev": "Visual Studio Code",
  "insiders.vscode.dev": "Visual Studio Code",
};
/** App-scheme redirect targets of known desktop clients (scheme and host both fixed). */
export const VERIFIED_APP_REDIRECTS: Readonly<Record<string, string>> = {
  "cursor://anysphere.cursor-mcp": "Cursor",
  "cursor://anysphere.cursor-retrieval": "Cursor",
};

export interface RedirectTrust {
  /**
   * verified: a known client's documented redirect host. loopback: an app on the user's own
   * computer (local CLIs, RFC 8252). unverified: anything else.
   */
  kind: "verified" | "loopback" | "unverified";
  /** Where the browser goes after the decision, for the human to recognize. Plain text. */
  returnsTo: string;
  /** The known client behind a verified redirect, e.g. "Claude". */
  knownClient?: string;
}

/** Classifies a registered redirect URI. Anything that doesn't parse or isn't registrable is unverified. */
export function redirectTrust(redirectUri: unknown): RedirectTrust {
  if (!isAllowedRedirectUri(redirectUri)) return { kind: "unverified", returnsTo: "an unknown address" };
  const url = new URL(redirectUri);
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === "http") return { kind: "loopback", returnsTo: "an app on this computer" };
  if (scheme === "https") {
    // The default port only: https://claude.ai:8443 is a different origin from claude.ai.
    const knownClient = url.port === "" && Object.hasOwn(VERIFIED_REDIRECT_HOSTS, url.hostname) ? VERIFIED_REDIRECT_HOSTS[url.hostname] : undefined;
    return knownClient ? { kind: "verified", returnsTo: url.hostname, knownClient } : { kind: "unverified", returnsTo: url.host };
  }
  const app = `${scheme}://${url.hostname.toLowerCase()}`;
  if (url.port === "" && Object.hasOwn(VERIFIED_APP_REDIRECTS, app)) {
    const knownClient = VERIFIED_APP_REDIRECTS[app]!;
    return { kind: "verified", returnsTo: `${knownClient} on this computer (${scheme}://)`, knownClient };
  }
  return { kind: "unverified", returnsTo: `${scheme}:// (an app on this device)` };
}

/**
 * True when a client-supplied name claims to be this site ("Project Lucy", "Lucy", "lucy-mcp",
 * "L u c y", "1ucy"...). Compared on letters and digits only, with the usual look-alikes for
 * "l" folded in. Names are already reduced to printable ASCII by cleanClientName.
 */
export function claimsToBeLucy(name: unknown): boolean {
  if (typeof name !== "string") return false;
  const folded = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[1i!|]/g, "l")
    .replace(/[^a-z0-9]/g, "");
  return folded.includes("lucy");
}

/**
 * May a client with these redirect URIs use a name that claims to be Project Lucy? Only when
 * every one of them is a verified redirect target. Loopback doesn't count: any local program
 * can listen on localhost.
 */
export function mayUseLucyName(redirectUris: readonly unknown[]): boolean {
  return redirectUris.length > 0 && redirectUris.every((uri) => redirectTrust(uri).kind === "verified");
}

/** The name to show for a client: its own, unless it claims to be Project Lucy without a verified redirect. */
export function displayClientName(name: unknown, redirectUris: readonly unknown[], fallback = "MCP client"): string {
  const cleaned = cleanClientName(name, fallback);
  return claimsToBeLucy(cleaned) && !mayUseLucyName(redirectUris) ? fallback : cleaned;
}

/** Last line of defense in the browser before following a redirect the server handed back. */
export function isSafeRedirectTarget(value: unknown): value is string {
  return isAllowedRedirectUri(typeof value === "string" ? value.split("#")[0] : value);
}

/** Appends OAuth response parameters to a registered redirect URI (which may already have a query). */
export function withParams(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  return url.toString();
}

export const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
export const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

/** A short, safe display name from whatever a client registered or reported. */
export function cleanClientName(value: unknown, fallback = "MCP client"): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned || fallback;
}
