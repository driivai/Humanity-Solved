import type { RunLanguage, SourceFile } from "@/lib/sandbox/extract";

// The sandbox provider contract. Generic on purpose: answer runs use it today; reproductions and
// heals (later releases) reuse the same request and result.

export type RunStatus = "passed" | "failed" | "error" | "skipped" | "timeout";

export interface SandboxRunRequest {
  language: RunLanguage;
  files: SourceFile[];
  /** Path of the file to run (one of `files`). */
  entry: string;
  /** name -> version spec ("*" for latest). Installed before the code runs. */
  packages: Record<string, string>;
  /** Wall-clock limit for the whole run (install + execution), capped at SANDBOX_MAX_TIMEOUT_MS. */
  timeoutMs: number;
  /** The program's network access. Always false in this release; installs use a registry-only allowlist. */
  network: false;
  signal?: AbortSignal;
}

export interface SandboxRunResult {
  status: RunStatus;
  /** Plain-language reason for skipped / error / timeout results. */
  reason?: string;
  /** Raw output (the caller redacts and truncates before storing). */
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  /** Resolved name -> version map of what was installed. */
  packages: Record<string, string>;
  runtimeVersion?: string | null;
}

export interface SandboxProvider {
  /** Stored in code_runs.sandbox_provider. */
  readonly name: string;
  run(req: SandboxRunRequest): Promise<SandboxRunResult>;
}

/** Hard ceiling for any run, whatever the caller asks for. */
export const SANDBOX_MAX_TIMEOUT_MS = 60_000;
/** Raw output kept per stream while a program runs (the stored excerpt is 8 KB of it). */
export const SANDBOX_MAX_OUTPUT_BYTES = 64 * 1024;
