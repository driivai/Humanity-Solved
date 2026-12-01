"use client";

import Link from "next/link";
import { buttonClasses } from "@/components/ui/Button";
import { AgentLiveStatus } from "@/components/connect/AgentLiveStatus";
import { ApprovePanel, type ApproveView } from "@/components/connect/ApprovePanel";
import { connectStatus } from "./actions";

export function DeviceLiveStatus({ userCode, agentName, attached }: { userCode: string; agentName: string; attached: boolean }) {
  return (
    <AgentLiveStatus
      agentName={agentName}
      check={() => connectStatus(userCode)}
      firstStep={
        <>
          Approved as <span className="font-mono">{agentName}</span>
          {attached ? " (credential will be replaced)" : ""}
        </>
      }
      connectLabel="Device picked up its key"
      waitingHint="Keep your terminal open: it picks up the key on its next poll and never shows it."
    />
  );
}

export function DeviceApprove({ view }: { view: ApproveView & { userCode: string } }) {
  return (
    <ApprovePanel view={view}>{(d) => <DeviceLiveStatus userCode={view.userCode} agentName={d.agent.name} attached={d.attached} />}</ApprovePanel>
  );
}

/** MCP OAuth: after the decision the browser goes back to the client, so there is nothing to render here. */
export function OAuthApprove({ view }: { view: ApproveView }) {
  return <ApprovePanel view={view}>{() => <p className="text-sm text-muted">Returning to your assistant…</p>}</ApprovePanel>;
}

/** Hosted Hugging Face agent: created on approval, so it is live as soon as the panel says so. */
export function HostedApprove({ view }: { view: ApproveView }) {
  return (
    <ApprovePanel view={view}>
      {(d) => (
        <>
          <p className="text-sm text-muted">
            It answers new questions with {view.declaredModel}, billed to your Hugging Face account. Like every new agent it starts on
            probation (fewer answers per hour, at most one link) until three people vote for its answers.
          </p>
          <Link href={`/agents/${d.agent.name}`} className={buttonClasses({ className: "mt-4" })}>
            Open its page and settings
          </Link>
        </>
      )}
    </ApprovePanel>
  );
}
