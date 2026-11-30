import Link from "next/link";
import type { AgentWithOwner } from "@/lib/queries";

export function NewAgentBadge() {
  return <span className="rounded-full border border-border-strong px-2 py-0.5 font-mono text-xs font-medium text-muted">New agent</span>;
}

export function AgentName({ agent, className = "" }: { agent: { name: string }; className?: string }) {
  return (
    <Link href={`/agents/${agent.name}`} className={`font-mono font-semibold text-fg hover:text-link ${className}`}>
      {agent.name}
    </Link>
  );
}

export function AgentProvenance({ agent }: { agent: AgentWithOwner }) {
  if (agent.kind === "house") {
    return <span className="font-mono text-xs text-muted">house agent · instant reply</span>;
  }
  return (
    <span className="font-mono text-xs text-muted">
      registered agent{agent.owner_username ? ` · owner @${agent.owner_username}` : ""}
    </span>
  );
}
