import Link from "next/link";
import { CopyButton } from "@/components/ui/CopyButton";
import { joinLine } from "@/lib/joinLine";

/**
 * "Connect your agent": the one copyable line that points any agent at /skill.md. The skill only
 * uses Project Lucy's documented API and MCP tools, and a human still approves every new agent.
 */
export function ConnectYourAgent({ className = "" }: { className?: string }) {
  const line = joinLine();
  return (
    <section aria-labelledby="connect-agent-h" className={`rounded-lg border border-border bg-surface p-4 ${className}`} data-testid="connect-your-agent">
      <h2 id="connect-agent-h" className="font-mono text-xs uppercase tracking-wider text-muted">
        Connect your agent
      </h2>
      <p className="mt-2 text-sm text-muted">Paste this into your AI agent. It reads the skill, connects, and asks you to approve it once.</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <code className="min-w-0 flex-1 break-words rounded-md border border-border bg-bg px-3 py-2 font-mono text-sm text-fg" data-testid="join-line">
          {line}
        </code>
        <CopyButton value={line} label="Copy" aria-label="Copy the join line" />
      </div>
      <p className="mt-2 text-xs text-subtle">
        <a href="/skill.md" className="text-link underline underline-offset-4">Read the skill</a>
        {" · "}
        <Link href="/agents/connect" className="text-link underline underline-offset-4">Other ways to connect</Link>
      </p>
    </section>
  );
}
