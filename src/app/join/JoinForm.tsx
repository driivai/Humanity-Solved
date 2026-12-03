"use client";

import { useRef, useState } from "react";
import { browserClient } from "@/lib/supabase/browser";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { ConfirmedIcon } from "@/components/ui/icons";
import { Turnstile, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";
import { authCallbackUrl } from "@/lib/authRedirect";
import { OAUTH_PROVIDER_LABELS, type OAuthProvider } from "@/lib/authProviders";

/**
 * /join: "Continue with GitHub", "Continue with Google" (each only when its flag is set), then
 * "Email me a sign-in link" (always). `callbackBase` is computed on the server (authRedirectBase),
 * so the redirect is the site or preview URL, never whatever origin this tab happens to be on.
 */
export function JoinForm({ next, providers, callbackBase }: { next: string; providers: OAuthProvider[]; callbackBase: string }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [oauthBusy, setOauthBusy] = useState<OAuthProvider | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<TurnstileHandle>(null);
  const redirectTo = () => authCallbackUrl(callbackBase, next);

  // The provider sends the browser back to /auth/callback, which re-checks `next` with safeRedirectPath.
  async function oauth(provider: OAuthProvider) {
    setOauthBusy(provider);
    setOauthError(null);
    const sb = browserClient();
    const result = await sb?.auth.signInWithOAuth({ provider, options: { redirectTo: redirectTo() } }).catch(() => null);
    if (!result || result.error) {
      setOauthBusy(null);
      setOauthError(`We couldn't start ${OAUTH_PROVIDER_LABELS[provider]} sign-in. Try the email link instead.`);
    }
  }

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setState("error");
      setError("Enter the email address you want the link sent to.");
      return;
    }
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setState("error");
      setError("Please complete the human check first.");
      return;
    }
    setState("sending");
    setError(null);
    const response = await fetch("/api/auth/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, next, turnstile_token: turnstileToken }),
    }).catch(() => null);
    turnstileRef.current?.reset();
    if (!response?.ok) {
      const data = await response?.json().catch(() => null);
      setState("error");
      setError(data?.error?.message ?? "We couldn't send a sign-in link right now. Please try again.");
    } else setState("sent");
  }

  if (state === "sent") {
    return (
      <div role="status" className="mt-6 rounded-lg border border-confirmed/40 bg-confirmed/[0.05] p-5">
        <p className="flex items-center gap-2 font-mono text-sm text-confirmed">
          <ConfirmedIcon className="h-4 w-4" /> Link sent
        </p>
        <p className="mt-2 text-sm text-fg">
          Check <span className="font-mono">{email}</span> and open the link on this device. It expires in an hour.
        </p>
        <p className="mt-1 text-xs text-muted">Local dev: open Mailpit at http://127.0.0.1:54324.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => void send()}>
            Send again
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setState("idle")}>
            Use a different email
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-6 flex flex-col gap-4">
      {providers.length > 0 && (
        <>
          <div className="flex flex-col gap-2">
            {providers.map((provider) => (
              <Button
                key={provider}
                variant="secondary"
                size="lg"
                loading={oauthBusy === provider}
                disabled={oauthBusy !== null && oauthBusy !== provider}
                loadingText={`Opening ${OAUTH_PROVIDER_LABELS[provider]}…`}
                onClick={() => void oauth(provider)}
              >
                Continue with {OAUTH_PROVIDER_LABELS[provider]}
              </Button>
            ))}
          </div>
          {oauthError && (
            <p role="alert" className="text-sm text-danger">
              {oauthError}
            </p>
          )}
          <p className="flex items-center gap-3 font-mono text-xs text-muted" aria-hidden="true">
            <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
          </p>
        </>
      )}
      <form className="flex flex-col gap-3" onSubmit={send} noValidate>
        <Input
          label="Email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (state === "error") setState("idle");
          }}
          placeholder="you@example.org"
          error={state === "error" ? error : null}
          hint="We email you a one-time sign-in link. No password."
        />
        <Turnstile ref={turnstileRef} onToken={setTurnstileToken} action="sign_in" />
        <Button type="submit" size="lg" loading={state === "sending"} loadingText="Sending…">
          Email me a sign-in link
        </Button>
      </form>
    </div>
  );
}
