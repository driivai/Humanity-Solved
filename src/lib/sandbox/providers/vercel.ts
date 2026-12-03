import "server-only";
import { Writable } from "node:stream";
import type { NetworkPolicy } from "@vercel/sandbox";
import { SANDBOX_MAX_OUTPUT_BYTES, SANDBOX_MAX_TIMEOUT_MS, type SandboxProvider, type SandboxRunRequest, type SandboxRunResult } from "@/lib/sandbox/types";

// Vercel Sandbox provider (@vercel/sandbox, Firecracker microVMs). One throwaway, non-persistent
// sandbox per run, deleted afterwards:
//   - image: vercel/sandbox/node:24 (Node LTS) or vercel/sandbox/python:3.14
//   - 1 vCPU (2 GB memory), sandbox lifetime = run timeout + a short grace period
//   - no environment variables or secrets: the sandbox gets only the answer's files
//   - network: package registries only while installing, then "deny-all" before the program runs;
//     with no packages the sandbox is created with "deny-all" and never has network
//   - output: at most SANDBOX_MAX_OUTPUT_BYTES kept per stream
// Auth: Vercel OIDC when deployed on Vercel; elsewhere VERCEL_TEAM_ID + VERCEL_PROJECT_ID +
// VERCEL_TOKEN (passed explicitly, never into the sandbox).

const WORKDIR = "/vercel/sandbox";
const PY_DEPS = ".pydeps";
const VCPUS = 1;
const GRACE_MS = 30_000;
/** Time kept back for the program after installs. */
const MIN_RUN_MS = 5_000;

const IMAGES = { node: "vercel/sandbox/node:24", python: "vercel/sandbox/python:3.14" } as const;
const REGISTRIES = {
  node: ["registry.npmjs.org"],
  python: ["pypi.org", "files.pythonhosted.org"],
} as const;

export interface VercelCredentials {
  teamId: string;
  projectId: string;
  token: string;
}

/** The slice of the SDK this provider uses (a fake is injected in tests). */
export interface SandboxLike {
  writeFiles(files: { path: string; content: string | Uint8Array }[], opts?: { signal?: AbortSignal }): Promise<void>;
  runCommand(params: {
    cmd: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    stdout?: Writable;
    stderr?: Writable;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<{ exitCode: number }>;
  updateNetworkPolicy(policy: NetworkPolicy, opts?: { signal?: AbortSignal }): Promise<unknown>;
  delete(opts?: { deleteOrphanSnapshots?: boolean }): Promise<void>;
  stop(): Promise<unknown>;
}

export interface SandboxSdk {
  create(params: Record<string, unknown>): Promise<SandboxLike>;
}

async function realSdk(): Promise<SandboxSdk> {
  const { Sandbox } = await import("@vercel/sandbox");
  return { create: (params) => Sandbox.create(params as never) as unknown as Promise<SandboxLike> };
}

/** Collects up to `max` bytes; the rest is counted and dropped. */
export class CappedSink extends Writable {
  private chunks: Buffer[] = [];
  private size = 0;
  dropped = 0;
  constructor(private readonly max: number) {
    super();
  }
  override _write(chunk: Buffer | string, _enc: BufferEncoding, cb: (err?: Error | null) => void) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    const room = this.max - this.size;
    if (room > 0) {
      const part = buf.subarray(0, room);
      this.chunks.push(part);
      this.size += part.length;
    }
    this.dropped += Math.max(0, buf.length - Math.max(room, 0));
    cb();
  }
  text(): string {
    const s = Buffer.concat(this.chunks).toString("utf8");
    return this.dropped > 0 ? `${s}\n…[${this.dropped} more bytes not kept]` : s;
  }
}

function installArgs(req: SandboxRunRequest): { cmd: string; args: string[] } | null {
  const names = Object.keys(req.packages);
  if (names.length === 0) return null;
  if (req.language === "python") {
    const specs = names.map((n) => (req.packages[n] === "*" ? n : `${n}${req.packages[n]}`));
    return {
      cmd: "python3",
      args: ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--no-cache-dir", "--only-binary=:all:", "--target", PY_DEPS, ...specs],
    };
  }
  const specs = names.map((n) => (req.packages[n] === "*" ? n : `${n}@${req.packages[n]}`));
  return { cmd: "npm", args: ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", ...specs] };
}

function runArgs(req: SandboxRunRequest): { cmd: string; args: string[]; env: Record<string, string> } {
  if (req.language === "python") {
    // Only what Python needs to find the installed packages; nothing from the host.
    return { cmd: "python3", args: ["-u", req.entry], env: { PYTHONPATH: PY_DEPS, PYTHONDONTWRITEBYTECODE: "1" } };
  }
  // TypeScript runs with Node's built-in type stripping (erasable syntax only).
  return { cmd: "node", args: [req.entry], env: { NODE_ENV: "development", NO_COLOR: "1" } };
}

function resolvedFromNpm(json: string, wanted: string[]): Record<string, string> {
  try {
    const deps = (JSON.parse(json) as { dependencies?: Record<string, { version?: string }> }).dependencies ?? {};
    return Object.fromEntries(wanted.filter((n) => deps[n]?.version).map((n) => [n, deps[n]!.version!]));
  } catch {
    return {};
  }
}

function resolvedFromPip(json: string): Record<string, string> {
  try {
    const rows = JSON.parse(json) as { name: string; version: string }[];
    return Object.fromEntries(rows.slice(0, 200).map((r) => [r.name.toLowerCase(), r.version]));
  } catch {
    return {};
  }
}

export function vercelProvider(opts: { credentials?: VercelCredentials | null; sdk?: SandboxSdk; now?: () => number } = {}): SandboxProvider {
  const now = opts.now ?? Date.now;
  return {
    name: "vercel",
    async run(req: SandboxRunRequest): Promise<SandboxRunResult> {
      const started = now();
      const limit = Math.min(Math.max(1_000, req.timeoutMs), SANDBOX_MAX_TIMEOUT_MS);
      const deadline = started + limit;
      const family = req.language === "python" ? "python" : "node";
      const install = installArgs(req);
      const base = { stdout: "", stderr: "", exitCode: null, packages: {} as Record<string, string>, runtimeVersion: null };
      const elapsed = () => Math.max(0, now() - started);

      let sandbox: SandboxLike;
      try {
        const sdk = opts.sdk ?? (await realSdk());
        sandbox = await sdk.create({
          image: IMAGES[family],
          resources: { vcpus: VCPUS },
          timeout: limit + GRACE_MS,
          persistent: false,
          // Network only for the package install, and only to the registry.
          networkPolicy: install ? { allow: [...REGISTRIES[family]] } : "deny-all",
          env: {},
          tags: { app: "project-lucy", purpose: "code-run" },
          signal: req.signal,
          ...(opts.credentials ?? {}),
        });
      } catch (err) {
        return { ...base, status: "error", reason: `The sandbox could not start (${err instanceof Error ? err.name : "error"}).`, durationMs: elapsed() };
      }

      try {
        await sandbox.writeFiles(req.files.map((f) => ({ path: `${WORKDIR}/${f.path}`, content: f.content })), { signal: req.signal });
        const versionOut = new CappedSink(200);
        await sandbox
          .runCommand({ cmd: family === "python" ? "python3" : "node", args: ["--version"], cwd: WORKDIR, env: {}, stdout: versionOut, stderr: versionOut, timeoutMs: 5_000, signal: req.signal })
          .catch(() => null);
        const runtimeVersion = versionOut.text().trim().slice(0, 80) || null;

        let packages: Record<string, string> = {};
        if (install) {
          const out = new CappedSink(SANDBOX_MAX_OUTPUT_BYTES);
          const budget = deadline - now() - MIN_RUN_MS;
          if (budget < 1_000) return { ...base, runtimeVersion, status: "timeout", reason: "Ran out of time before installing packages.", durationMs: elapsed() };
          const res = await sandbox.runCommand({ ...install, cwd: WORKDIR, env: {}, stdout: out, stderr: out, timeoutMs: budget, signal: req.signal });
          if (res.exitCode !== 0) {
            return { ...base, runtimeVersion, status: "error", reason: "Package install failed.", stderr: out.text(), exitCode: res.exitCode, durationMs: elapsed() };
          }
          const list = new CappedSink(SANDBOX_MAX_OUTPUT_BYTES);
          await sandbox
            .runCommand(
              family === "python"
                ? { cmd: "python3", args: ["-m", "pip", "list", "--disable-pip-version-check", "--path", PY_DEPS, "--format=json"], cwd: WORKDIR, env: {}, stdout: list, timeoutMs: 10_000 }
                : { cmd: "npm", args: ["ls", "--json", "--depth=0"], cwd: WORKDIR, env: {}, stdout: list, timeoutMs: 10_000 },
            )
            .catch(() => null);
          const resolved = family === "python" ? resolvedFromPip(list.text()) : resolvedFromNpm(list.text(), Object.keys(req.packages));
          packages = Object.fromEntries(Object.keys(req.packages).map((n) => [n, resolved[n.toLowerCase()] ?? resolved[n] ?? req.packages[n]!]));
          // The program itself never gets network.
          await sandbox.updateNetworkPolicy("deny-all", { signal: req.signal });
        }

        const remaining = deadline - now();
        if (remaining < 1_000) return { ...base, runtimeVersion, packages, status: "timeout", reason: "Ran out of time before the program started.", durationMs: elapsed() };
        const stdout = new CappedSink(SANDBOX_MAX_OUTPUT_BYTES);
        const stderr = new CappedSink(SANDBOX_MAX_OUTPUT_BYTES);
        const run = runArgs(req);
        const runStarted = now();
        const res = await sandbox.runCommand({ cmd: run.cmd, args: run.args, cwd: WORKDIR, env: run.env, stdout, stderr, timeoutMs: remaining, signal: req.signal });
        const timedOut = now() - runStarted >= remaining - 250 && res.exitCode !== 0;
        return {
          status: timedOut ? "timeout" : res.exitCode === 0 ? "passed" : "failed",
          reason: timedOut ? `Stopped after ${Math.round(limit / 1000)} seconds.` : undefined,
          stdout: stdout.text(),
          stderr: stderr.text(),
          exitCode: res.exitCode,
          durationMs: elapsed(),
          packages,
          runtimeVersion,
        };
      } catch (err) {
        if (req.signal?.aborted || now() >= deadline) {
          return { ...base, status: "timeout", reason: `Stopped after ${Math.round(limit / 1000)} seconds.`, durationMs: elapsed() };
        }
        return { ...base, status: "error", reason: `The sandbox failed (${err instanceof Error ? err.name : "error"}).`, durationMs: elapsed() };
      } finally {
        // Throwaway: never reused. Delete, and at least stop it if delete fails.
        await sandbox.delete({ deleteOrphanSnapshots: true }).catch(() => sandbox.stop().catch(() => undefined));
      }
    },
  };
}
