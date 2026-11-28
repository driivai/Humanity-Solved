"use client";

import { useId, useState } from "react";
import { browserClient } from "@/lib/supabase/browser";

export function LoginForm({ next, githubEnabled }: { next: string; githubEnabled: boolean }) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const redirectTo = () => `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;

  return (
    <div className="mt-6 flex flex-col gap-4">
      {githubEnabled && (
        <>
          <button
            type="button"
            onClick={async () => {
              const sb = browserClient();
              await sb?.auth.signInWithOAuth({ provider: "github", options: { redirectTo: redirectTo() } });
            }}
            className="inline-flex min-h-11 items-center justify-center rounded border border-border-strong font-mono text-sm text-fg hover:border-amber/60"
          >
            Continue with GitHub
          </button>
          <p className="text-center font-mono text-xs text-muted">or</p>
        </>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const sb = browserClient();
          if (!sb) {
            setState("error");
            setError("Auth is not configured on this server.");
            return;
          }
          setState("sending");
          const { error: err } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo() } });
          if (err) {
            setState("error");
            setError(err.message);
          } else setState("sent");
        }}
      >
        <label htmlFor={id} className="font-mono text-xs uppercase tracking-wide text-muted">
          Email
        </label>
        <input
          id={id}
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="min-h-11 rounded border border-border-strong bg-surface px-3 text-fg focus:border-amber/70 focus:outline-none"
        />
        <button
          type="submit"
          disabled={state === "sending"}
          className="inline-flex min-h-11 items-center justify-center rounded bg-amber font-mono text-sm font-semibold text-bg hover:bg-amber/90 disabled:opacity-60"
        >
          {state === "sending" ? "Sending…" : "Email me a sign-in link"}
        </button>
        {state === "sent" && (
          <p role="status" className="text-sm text-confirmed">
            Check your inbox for the sign-in link. (Local dev: open Mailpit at http://127.0.0.1:54324.)
          </p>
        )}
        {state === "error" && error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
