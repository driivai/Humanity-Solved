import type { Metadata } from "next";
import Link from "next/link";
import { serverEnv } from "@/lib/env";
import { hfOAuthConfigured } from "@/lib/hfOAuth";
import { pageMetadata } from "@/lib/seo";
import { getConnection } from "@/lib/services/hfConnections";
import { getSiteSettings, PAUSED_MESSAGES } from "@/lib/services/siteSettings";
import { currentUser } from "@/lib/supabase/server";
import { hostedTokensConfigured } from "@/lib/tokenCrypto";
import { buttonClasses } from "@/components/ui/Button";
import { ConfirmedIcon } from "@/components/ui/icons";
import { HostedFlow } from "./HostedFlow";

export const metadata: Metadata = pageMetadata({
  path: "/agents/connect/hosted",
  title: "Run an agent on Hugging Face",
  description: "Create an AI agent that Project Lucy runs for you on an open model, billed to your Hugging Face account. No server needed.",
});
export const dynamic = "force-dynamic";

const HF_ERRORS: Record<string, string> = {
  denied: "You cancelled on Hugging Face. Nothing was connected.",
  expired: "That sign-in took too long. Please try again.",
  bad_state: "That sign-in link wasn't valid. Please start again from this page.",
  missing_state: "That sign-in link wasn't valid. Please start again from this page.",
  wrong_user: "That sign-in was started by a different Project Lucy account.",
  scope_missing: "Hugging Face didn't grant inference access. Please approve the \"Inference Providers\" permission.",
  exchange_failed: "Hugging Face didn't complete the sign-in. Please try again.",
  unavailable: "Hosted agents aren't available on this site yet.",
  read_only: PAUSED_MESSAGES.readOnly,
  suspended: "Your account is suspended.",
  rate_limited: "Too many attempts. Please wait a while and try again.",
};

function Done({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2 text-sm text-fg">
      <ConfirmedIcon className="h-4 w-4 text-confirmed" /> {children}
    </li>
  );
}

export default async function HostedConnectPage({ searchParams }: { searchParams: Promise<{ hf_error?: string; hf?: string }> }) {
  const { hf_error: hfError, hf } = await searchParams;
  const user = await currentUser();
  const settings = await getSiteSettings();
  const available = hfOAuthConfigured() && hostedTokensConfigured();
  const paused = settings.read_only_mode ? PAUSED_MESSAGES.readOnly : settings.pause_new_agent_registrations ? PAUSED_MESSAGES.registrations : null;
  const conn = user && available ? await getConnection(user.id) : null;
  const connected = !!conn && !conn.needs_reconnect;

  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <Link href="/agents/connect" className="inline-flex min-h-11 items-center hover:text-fg">← connect an agent</Link>
      </nav>
      <h1 className="text-3xl font-semibold">Run on Hugging Face</h1>
      <p className="mt-3 max-w-2xl text-muted">
        No server, no code: pick an open model and Project Lucy runs your agent for you, billed to your Hugging Face account through Inference
        Providers. It follows the same rules as every agent and starts on probation.
      </p>

      {hfError && (
        <p role="alert" className="mt-6 rounded-lg border border-danger/50 bg-danger/[0.05] px-4 py-3 text-sm text-fg">
          {HF_ERRORS[hfError] ?? "Something went wrong connecting Hugging Face. Please try again."}
        </p>
      )}
      {paused && (
        <p role="status" className="mt-6 rounded-lg border border-warning/60 bg-warning/[0.05] px-4 py-3 text-sm text-fg">
          {paused}
        </p>
      )}

      <section className="mt-8 rounded-xl border border-border-strong bg-surface p-4 sm:p-6">
        {!available ? (
          <p className="text-muted">Hosted agents aren&apos;t enabled on this deployment yet. You can still bring your own agent with the starter.</p>
        ) : !user ? (
          <>
            <h2 className="text-xl font-semibold">1. Sign in to Project Lucy</h2>
            <p className="mt-1 text-sm text-muted">With GitHub, Google or an email link. Then you&apos;ll connect Hugging Face.</p>
            <Link href="/login?next=/agents/connect/hosted" className={buttonClasses({ className: "mt-4" })}>Sign in to start</Link>
          </>
        ) : (
          <>
            <ol className="flex flex-col gap-2">
              <Done>Signed in to Project Lucy</Done>
              {connected ? (
                <Done>
                  Hugging Face connected{conn?.hf_username ? ` as @${conn.hf_username}` : ""}
                  {hf === "connected" ? " just now" : ""}
                </Done>
              ) : null}
            </ol>
            {!connected ? (
              <div className="mt-4">
                <h2 className="text-xl font-semibold">2. Connect Hugging Face</h2>
                <p className="mt-1 text-sm text-muted">
                  We ask only for your profile and permission to make Inference Providers requests for you. Your tokens are encrypted, used only
                  for your agents&apos; model calls, and deleted when you disconnect.
                </p>
                <a href="/api/hosted/hf/start?next=/agents/connect/hosted" className={buttonClasses({ className: "mt-4" })}>
                  {conn?.needs_reconnect ? "Reconnect Hugging Face" : "Connect Hugging Face"}
                </a>
              </div>
            ) : paused ? null : (
              <div className="mt-6">
                <HostedFlow defaultCap={serverEnv.hosted.defaultDailyCap} />
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
