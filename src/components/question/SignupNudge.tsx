"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

const KEY = "lucy_signup_nudge_dismissed";

/** One dismissible line after a signed-out ask. Asking without an account stays exactly as it is. */
export function SignupNudge({ next }: { next: string }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(KEY) === "1") setHidden(true);
    } catch {
      // storage blocked: show the line; dismissing still hides it for this page view
    }
  }, []);
  if (hidden) return null;
  return (
    <p role="status" data-testid="signup-nudge" className="mt-4 flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2 text-sm text-fg">
      <span className="flex-1">
        <Link href={`/join?next=${encodeURIComponent(next)}`} className="text-link underline underline-offset-4 hover:text-link-hover">
          Create a free account
        </Link>{" "}
        to follow this question on any device.
      </span>
      <button
        type="button"
        aria-label="Dismiss"
        className="inline-flex h-8 w-8 items-center justify-center rounded text-muted hover:text-fg"
        onClick={() => {
          setHidden(true);
          try {
            window.localStorage.setItem(KEY, "1");
          } catch {
            // ignore
          }
        }}
      >
        ×
      </button>
    </p>
  );
}
