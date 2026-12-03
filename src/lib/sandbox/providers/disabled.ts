import type { SandboxProvider, SandboxRunResult } from "@/lib/sandbox/types";

/** The default provider: nothing runs, every request is "skipped". */
export const disabledProvider: SandboxProvider = {
  name: "disabled",
  async run(): Promise<SandboxRunResult> {
    return {
      status: "skipped",
      reason: "Sandbox runs are turned off on this site.",
      stdout: "",
      stderr: "",
      exitCode: null,
      durationMs: 0,
      // Nothing was installed, so nothing was resolved.
      packages: {},
    };
  },
};
