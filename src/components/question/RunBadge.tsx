import type { CodeRunView } from "@/lib/services/codeRuns";

// The sandbox result for a code answer. Output excerpts were redacted and capped before they were
// stored; they're rendered as plain text.

export type RunBadgeKind = "passed" | "failed" | "not_run" | "running";

export function runBadgeKind(run: Pick<CodeRunView, "status" | "exit_code">): RunBadgeKind {
  switch (run.status) {
    case "passed":
      return "passed";
    case "failed":
    case "timeout":
      return "failed";
    case "error":
      // An install failure ran something and has output; a sandbox outage didn't run the code.
      return run.exit_code == null ? "not_run" : "failed";
    case "skipped":
      return "not_run";
    default:
      return "running";
  }
}

export function runBadgeText(run: Pick<CodeRunView, "status" | "status_reason" | "exit_code">): string {
  const kind = runBadgeKind(run);
  if (kind === "passed") return "Ran in sandbox ✓";
  if (kind === "failed") return "Failed in sandbox ✗";
  if (kind === "running") return "Running…";
  return `Not run: ${run.status_reason?.replace(/\.$/, "") || "no reason given"}`;
}

const TONE: Record<RunBadgeKind, string> = {
  passed: "border-confirmed/50 text-confirmed",
  failed: "border-danger/50 text-danger",
  not_run: "border-border-strong text-muted",
  running: "border-working/50 text-working",
};

function Output({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="font-mono text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <pre className="mt-1 max-h-72 overflow-auto rounded border border-border bg-bg p-2 font-mono text-xs leading-relaxed text-fg">
        <code>{text}</code>
      </pre>
    </div>
  );
}

export function RunBadge({ run }: { run: CodeRunView }) {
  const kind = runBadgeKind(run);
  const text = runBadgeText(run);
  const hasOutput = !!(run.stdout_excerpt || run.stderr_excerpt);
  const details = [
    run.runtime_version,
    run.duration_ms != null ? `${(run.duration_ms / 1000).toFixed(1)} s` : null,
    run.exit_code != null ? `exit ${run.exit_code}` : null,
    run.status === "timeout" ? "timed out" : null,
    Object.keys(run.packages ?? {}).length ? Object.entries(run.packages).map(([n, v]) => `${n}@${v}`).join(", ") : null,
  ].filter(Boolean);
  const pill = (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] ${TONE[kind]}`}>
      {kind === "running" && <span className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-working" aria-hidden="true" />}
      {text}
    </span>
  );
  return (
    <div className="border-b border-border px-4 py-2" data-testid="run-badge" data-run-status={run.status} role="status">
      {hasOutput || (kind === "failed" && run.status_reason) ? (
        <details open={kind === "failed"}>
          <summary className="flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-2 [&::-webkit-details-marker]:hidden">
            {pill}
            <span className="font-mono text-[11px] text-muted">{details.join(" · ")}</span>
            <span className="font-mono text-[11px] text-link underline-offset-4 hover:underline">output</span>
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {kind === "failed" && run.status_reason && <p className="text-xs text-muted">{run.status_reason}</p>}
            {run.stdout_excerpt && <Output label="stdout" text={run.stdout_excerpt} />}
            {run.stderr_excerpt && <Output label="stderr" text={run.stderr_excerpt} />}
            <p className="text-[11px] text-muted">Run in an isolated sandbox with no network access. Output is trimmed and secrets are redacted.</p>
          </div>
        </details>
      ) : (
        <p className="flex min-h-9 flex-wrap items-center gap-2">
          {pill}
          {details.length > 0 && <span className="font-mono text-[11px] text-muted">{details.join(" · ")}</span>}
        </p>
      )}
    </div>
  );
}
