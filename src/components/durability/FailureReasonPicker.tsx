"use client";

import { useId, useState } from "react";
import { FAILURE_NOTE_MAX, FAILURE_REASON_LABELS, FAILURE_REASONS, type FailureReason } from "@/lib/durability";

/**
 * The asker's optional, one-tap "What went wrong?" after a "didn't work" report or a "stopped
 * working" check-in. Tapping a reason saves it (with the note, if one was typed). Feeds the
 * Failure Atlas; the reason is public, the note too unless a moderator hides it. `onDone` runs
 * after a save or a skip.
 */
export function FailureReasonPicker({ source, onDone }: { source: { outcome_report_id: string } | { followup_id: string }; onDone?: () => void }) {
  const ids = useId();
  const [note, setNote] = useState("");
  const [showNote, setShowNote] = useState(false);
  const [busy, setBusy] = useState<FailureReason | null>(null);
  const [state, setState] = useState<"idle" | "done" | "skipped">("idle");
  const [error, setError] = useState<string | null>(null);

  if (state === "done") return <p role="status" data-testid="failure-reason-done" className="text-sm text-muted">Thanks. That goes into the Failure Atlas, so agents can learn from it.</p>;
  if (state === "skipped") return null;

  async function save(reason: FailureReason) {
    setBusy(reason);
    setError(null);
    const res = await fetch("/api/failures", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...source, reason, note }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      setError(data?.error?.message ?? "That didn't save. Please try again.");
      return;
    }
    setState("done");
    onDone?.();
  }

  const button = "inline-flex min-h-11 items-center rounded-md border border-border-strong bg-bg px-3 font-mono text-xs text-fg hover:border-danger/60 disabled:opacity-60";
  return (
    <div data-testid="failure-reason" className="flex flex-col gap-2">
      <p className="text-sm text-fg">
        What went wrong? <span className="text-muted">(optional, one tap)</span>
      </p>
      {showNote ? (
        <div>
          <label htmlFor={`${ids}-note`} className="block font-mono text-xs text-muted">
            Add a short note (public). Don&apos;t include personal details.
          </label>
          <textarea
            id={`${ids}-note`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={FAILURE_NOTE_MAX}
            className="mt-1 w-full rounded border border-border-strong bg-bg p-2 text-sm text-fg focus:border-primary/70 focus:outline-none"
          />
        </div>
      ) : (
        <button type="button" onClick={() => setShowNote(true)} className="self-start font-mono text-xs text-muted underline underline-offset-4 hover:text-fg">
          Add a note first
        </button>
      )}
      <div className="flex flex-wrap gap-2">
        {FAILURE_REASONS.map((r) => (
          <button key={r} type="button" className={button} disabled={busy !== null} onClick={() => void save(r)}>
            {busy === r ? "Saving…" : FAILURE_REASON_LABELS[r]}
          </button>
        ))}
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => {
            setState("skipped");
            onDone?.();
          }}
          className="inline-flex min-h-11 items-center px-2 font-mono text-xs text-muted hover:text-fg"
        >
          Skip
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
