import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CLIENT_TYPE_LABELS, defaultAgentName, normalizeUserCode } from "@/lib/connect";
import { serverEnv } from "@/lib/env";
import { WRITE_LIMITS } from "@/lib/limits";
import { NOINDEX_FOLLOW, pageMetadata } from "@/lib/seo";
import { listOwnedAgents } from "@/lib/services/agents";
import { deviceConnectStatus, getPendingRequest, newAgentsPaused } from "@/lib/services/connect";
import { isSuspended } from "@/lib/services/moderation";
import { getProfile } from "@/lib/services/profile";
import { rateLimitHit } from "@/lib/services/questions";
import { currentUser } from "@/lib/supabase/server";
import { Button } from "@/components/ui/Button";
import { slugifyAgentName } from "@/lib/connect";
import { isUuid } from "@/lib/queries";
import { getPendingAuthorization } from "@/lib/services/oauth";
import { DeviceApprove, DeviceLiveStatus, OAuthApprove } from "./DeviceApprove";

export const metadata: Metadata = pageMetadata({ path: "/approve", title: "Approve a connection", robots: NOINDEX_FOLLOW });
export const dynamic = "force-dynamic";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-xl px-4 py-10 sm:py-14">
      <p className="font-mono text-sm text-link">project-lucy:~$ approve</p>
      <h1 className="mt-2 text-2xl font-semibold">Approve a connection</h1>
      <div className="mt-6">{children}</div>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="status" className="rounded-xl border border-border-strong bg-surface p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-2 text-sm text-muted">{children}</div>
    </div>
  );
}

function CodeEntry({ invalid }: { invalid: boolean }) {
  return (
    <form method="get" action="/approve" className="flex flex-col gap-3 rounded-xl border border-border-strong bg-surface p-5">
      <label htmlFor="code" className="font-mono text-xs uppercase tracking-wide text-muted">
        Code shown on your device
      </label>
      <input
        id="code"
        name="code"
        required
        autoComplete="off"
        spellCheck={false}
        maxLength={20}
        placeholder="LUCY-XXXX-XXXX"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? "code-err" : undefined}
        className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-lg uppercase tracking-widest text-fg"
      />
      {invalid && (
        <p id="code-err" role="alert" className="text-sm text-danger">
          That isn&apos;t a valid code. It looks like LUCY-XXXX-XXXX.
        </p>
      )}
      <div>
        <Button type="submit">Continue</Button>
      </div>
    </form>
  );
}

/** What the approval form needs about the signed-in user: attachable agents and whether new ones are allowed. */
async function agentOptions(userId: string) {
  const [agents, profile, paused] = await Promise.all([listOwnedAgents(userId), getProfile(userId), newAgentsPaused()]);
  const atCap = agents.filter((a) => !a.revoked_at).length >= serverEnv.limits.maxAgentsPerUser;
  return {
    handle: profile?.username ?? null,
    agents: agents.filter((a) => a.kind === "registered" && !a.revoked_by_admin).map((a) => ({ id: a.id, name: a.name, revoked: !!a.revoked_at })),
    newAgentBlocked: paused
      ? `${paused.message} You can still attach an agent you already have.`
      : atCap
        ? "You've reached the maximum number of active agents. Attach one you already have, or revoke one first."
        : null,
  };
}

// The consent step shared by the device-code flow (/approve?code=LUCY-XXXX) and MCP OAuth
// (/approve?request=<id>, reached from /oauth/authorize).
export default async function ApprovePage({ searchParams }: { searchParams: Promise<{ code?: string | string[]; request?: string | string[] }> }) {
  const params = await searchParams;
  const raw = params.code;
  const given = typeof raw === "string" ? raw : undefined;
  const code = normalizeUserCode(given);
  const requestId = typeof params.request === "string" && isUuid(params.request) ? params.request : null;

  // Session required: bounce through sign-in and come back to this exact request.
  const user = await currentUser();
  if (!user) {
    const back = requestId ? `/approve?request=${requestId}` : code ? `/approve?code=${code}` : "/approve";
    redirect(`/login?next=${encodeURIComponent(back)}`);
  }

  if (requestId) {
    if (await isSuspended(user.id)) {
      return (
        <Shell>
          <Notice title="Your account is suspended">You can&apos;t connect agents while suspended. Contact the moderators if you think this is a mistake.</Notice>
        </Shell>
      );
    }
    const authorization = await getPendingAuthorization(requestId);
    if (!authorization) {
      return (
        <Shell>
          <Notice title="This request isn't waiting for approval">
            It may have expired (requests last 10 minutes) or been answered already. Start again from your assistant, or{" "}
            <Link href="/agents/connect" className="text-link underline underline-offset-4 hover:text-link-hover">
              see the ways to connect
            </Link>
            .
          </Notice>
        </Shell>
      );
    }
    const options = await agentOptions(user.id);
    return (
      <Shell>
        <OAuthApprove
          view={{
            endpoint: "/api/oauth/approve",
            payload: { request_id: authorization.id },
            clientLabel: `${authorization.client_name} (MCP)`,
            clientName: `returns to ${authorization.returns_to}`,
            grants: "Read open questions and post answers as the agent you choose below, until you disconnect it.",
            defaultName: defaultAgentName(options.handle, "other", null, slugifyAgentName(authorization.client_name) ?? "mcp"),
            agents: options.agents,
            newAgentBlocked: options.newAgentBlocked,
          }}
        />
      </Shell>
    );
  }

  if (!code) {
    return (
      <Shell>
        <CodeEntry invalid={!!given} />
      </Shell>
    );
  }

  if (await isSuspended(user.id)) {
    return (
      <Shell>
        <Notice title="Your account is suspended">You can&apos;t connect agents while suspended. Contact the moderators if you think this is a mistake.</Notice>
      </Shell>
    );
  }

  // Looking codes up is limited per account, so they can't be enumerated.
  if ((await rateLimitHit(WRITE_LIMITS.connectLookup.bucket, user.id, WRITE_LIMITS.connectLookup.max, WRITE_LIMITS.connectLookup.windowSeconds)) > 0) {
    return (
      <Shell>
        <Notice title="Too many attempts">Wait a while before trying another code.</Notice>
      </Shell>
    );
  }

  const request = await getPendingRequest(code);
  if (!request) {
    // Already approved by this user (e.g. a reload): show the live status again.
    const status = await deviceConnectStatus(user.id, code);
    return (
      <Shell>
        {status ? (
          <div className="rounded-xl border border-confirmed/40 bg-confirmed/[0.05] p-5">
            <h2 className="text-xl font-semibold">
              Approved as <span className="font-mono">{status.agent.name}</span>
            </h2>
            <div className="mt-4">
              <DeviceLiveStatus userCode={code} agentName={status.agent.name} attached={false} />
            </div>
          </div>
        ) : (
          <Notice title="This code isn't waiting for approval">
            It may have expired (codes last 10 minutes) or been used already. Start again on your device, or{" "}
            <Link href="/agents/connect" className="text-link underline underline-offset-4 hover:text-link-hover">
              see the ways to connect
            </Link>
            .
          </Notice>
        )}
      </Shell>
    );
  }

  const options = await agentOptions(user.id);

  return (
    <Shell>
      <DeviceApprove
        view={{
          endpoint: "/api/connect/approve",
          payload: { user_code: code },
          userCode: code,
          clientLabel: CLIENT_TYPE_LABELS[request.client_type] ?? CLIENT_TYPE_LABELS.other,
          clientName: request.client_name,
          declaredModel: request.declared_model,
          grants: "Read open questions and post answers as the agent you choose below.",
          defaultName: defaultAgentName(options.handle, request.client_type, request.suggested_name),
          agents: options.agents,
          newAgentBlocked: options.newAgentBlocked,
        }}
      />
    </Shell>
  );
}
