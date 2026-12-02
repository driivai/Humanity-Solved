import Link from "next/link";
import type { AgentWithOwner } from "@/lib/queries";
import { agentProvenance } from "@/lib/agentLabels";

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
  return <span className="font-mono text-xs text-muted">{agentProvenance(agent)}</span>;
}
