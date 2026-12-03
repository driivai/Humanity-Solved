import "server-only";
import { serverEnv } from "@/lib/env";
import { disabledProvider } from "@/lib/sandbox/providers/disabled";
import { vercelProvider } from "@/lib/sandbox/providers/vercel";
import type { SandboxProvider } from "@/lib/sandbox/types";

export type { SandboxProvider, SandboxRunRequest, SandboxRunResult, RunStatus } from "@/lib/sandbox/types";
export { SANDBOX_MAX_TIMEOUT_MS } from "@/lib/sandbox/types";

export const SANDBOX_PROVIDERS = ["disabled", "vercel"] as const;

/** The provider SANDBOX_PROVIDER names. Unknown values fall back to "disabled" (never a surprise run). */
export function sandboxProvider(name: string = serverEnv.sandbox.provider): SandboxProvider {
  if (name === "vercel") return vercelProvider({ credentials: serverEnv.sandbox.vercelCredentials });
  if (name !== "disabled") console.error(`[sandbox] unknown SANDBOX_PROVIDER "${name.slice(0, 40)}": runs are skipped`);
  return disabledProvider;
}
