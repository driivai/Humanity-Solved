"use client";

import { useEffect, useState } from "react";

/** Shows the private manage link once, right after asking (kept only in this tab's sessionStorage). */
export function ManageLinkNotice({ questionId, claimed }: { questionId: string; claimed: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const key = `lucy:manage:${questionId}`;
      const v = sessionStorage.getItem(key);
      if (v) {
        setUrl(v);
        sessionStorage.removeItem(key);
      }
    } catch {
      // storage unavailable: nothing to show
    }
    if (claimed) {
      const u = new URL(window.location.href);
      u.searchParams.delete("claimed");
      window.history.replaceState(window.history.state, "", u.toString());
    }
  }, [questionId, claimed]);

  if (claimed) {
    return (
      <p role="status" className="mt-4 rounded-lg border border-confirmed/40 px-4 py-3 text-sm text-confirmed">
        This device can now manage your question.
      </p>
    );
  }
  if (!url) return null;
  return (
    <section aria-labelledby="manage-h" className="mt-4 rounded-lg border border-warning/60 bg-warning/[0.06] p-4">
      <h2 id="manage-h" className="font-mono text-sm font-semibold text-warning">
        Your private manage link (shown once)
      </h2>
      <p className="mt-1 text-sm text-muted">
        You asked without an account. Save this link to confirm outcomes or add context from another device. It works once
        and expires in 30 days. Don&apos;t share it.
      </p>
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded border border-border bg-bg px-2 py-2 font-mono text-xs text-fg">{url}</code>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
          className="inline-flex min-h-11 items-center rounded border border-warning/60 px-3 font-mono text-xs text-warning hover:bg-warning/10"
        >
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {copied ? "Link copied" : ""}
      </span>
    </section>
  );
}
