// Which one-click sign-in providers are switched on. A provider shows up only when its flag is
// "true" AND it is enabled in Supabase Auth (see docs/deploy.md). Client-safe: NEXT_PUBLIC_* only.

export const OAUTH_PROVIDERS = ["github", "google"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

export const OAUTH_PROVIDER_LABELS: Record<OAuthProvider, string> = { github: "GitHub", google: "Google" };

export function enabledOAuthProviders(
  env: { github?: string; google?: string } = {
    github: process.env.NEXT_PUBLIC_AUTH_GITHUB_ENABLED,
    google: process.env.NEXT_PUBLIC_AUTH_GOOGLE_ENABLED,
  },
): OAuthProvider[] {
  return OAUTH_PROVIDERS.filter((p) => env[p] === "true");
}
