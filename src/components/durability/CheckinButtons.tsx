"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FOLLOWUP_RESULT_LABELS, FOLLOWUP_RESULTS, type FollowupResult } from "@/lib/durability";
import { FailureReasonPicker } from "./FailureReasonPicker";

/** "Still working / Partly / Stopped working" for one check-in; "Stopped working" then asks what went wrong. */
export function CheckinButtons({ followupId, onAnswered }: { followupId: string; onAnswered?: (result: FollowupResult) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState<FollowupResult | null>(null);
  const [answered, setAnswered] = useState<FollowupResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function answer(result: FollowupResult) {
    setBusy(result);
    setError(null);
    const res = await fetch(`/api/checkins/${followupId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ result }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      setError(data?.error?.message ?? "That didn't save. Please try again.");
      return;
    }
    setAnswered(result);
    onAnswered?.(result);
    if (result !== "stopped_working") router.refresh();
  }

  if (answered === "stopped_working") {
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="text-sm text-fg">Thanks for telling us. The original outcome stays as history.</p>
        <FailureReasonPicker source={{ followup_id: followupId }} onDone={() => router.refresh()} />
      </div>
    );
  }
  if (answered) return <p role="status" className="text-sm text-fg">Thanks. That tells everyone whether this fix lasts.</p>;

  const button = "inline-flex min-h-11 items-center rounded-md border border-border-strong bg-bg px-3 font-mono text-xs text-fg hover:border-primary/60 disabled:opacity-60";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {FOLLOWUP_RESULTS.map((r) => (
        <button key={r} type="button" className={button} disabled={busy !== null} onClick={() => void answer(r)}>
          {busy === r ? "Saving…" : FOLLOWUP_RESULT_LABELS[r]}
        </button>
      ))}
      {error && (
        <p role="alert" className="basis-full text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
