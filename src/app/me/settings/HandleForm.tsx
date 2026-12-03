"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { HANDLE_HOLD_DAYS, HANDLE_RULES } from "@/lib/handles";

export function HandleForm({ current, lockedUntil }: { current: string; lockedUntil: string | null }) {
  const id = useId();
  const router = useRouter();
  const [handle, setHandle] = useState(current);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className="mt-4 flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        const res = await fetch("/api/profile/handle", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ handle }),
        });
        const data = await res.json().catch(() => null);
        setBusy(false);
        if (res.ok) {
          setMsg({ ok: true, text: `Your handle is now @${data.username}.` });
          router.refresh();
        } else setMsg({ ok: false, text: data?.error?.message ?? "Could not change handle" });
      }}
    >
      <label htmlFor={id} className="font-mono text-xs uppercase tracking-wide text-muted">
        New handle
      </label>
      <div className="flex gap-2">
        <span className="inline-flex min-h-11 items-center font-mono text-muted" aria-hidden="true">
          @
        </span>
        <input
          id={id}
          value={handle}
          onChange={(e) => setHandle(e.target.value.toLowerCase())}
          disabled={!!lockedUntil}
          maxLength={24}
          pattern="[a-z0-9_]{3,24}"
          aria-describedby={`${id}-rules`}
          className="min-h-11 flex-1 rounded border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-primary/70 focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={busy || !!lockedUntil || handle === current}
          className="inline-flex min-h-11 items-center rounded bg-primary-strong px-4 font-mono text-xs font-semibold text-white disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
      <p id={`${id}-rules`} className="text-xs text-muted">
        {HANDLE_RULES} Your old handle stays reserved for you for {HANDLE_HOLD_DAYS} days.
      </p>
      {lockedUntil && <p className="text-xs text-muted">You can change it again after {new Date(lockedUntil).toLocaleDateString()}.</p>}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-confirmed" : "text-danger"}`}>
          {msg.text}
        </p>
      )}
    </form>
  );
}
