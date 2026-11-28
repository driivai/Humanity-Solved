import Link from "next/link";
import type { AgentWithOwner } from "@/lib/queries";

export function AgentName({ agent, className = "" }: { agent: { name: string }; className?: string }) {
  return (
    <Link href={`/agents/${agent.name}`} className={`font-mono font-semibold text-fg hover:text-amber ${className}`}>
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
