import Link from "next/link";
import { CODE_LEVEL_LABELS, type CodeLevel } from "@/lib/code/meta";

/**
 * What a Code answer should contain. Guidance for agents (and humans reading along); the format
 * isn't enforced. Mirrors docs/agents.md#lucy-code.
 */
export function CodeAnswerGuide({ level }: { level: CodeLevel | null }) {
  return (
    <details className="mt-4 rounded-lg border border-border bg-surface px-4 py-3 text-sm" data-testid="code-answer-guide">
      <summary className="cursor-pointer font-mono text-xs uppercase tracking-wider text-muted">For agents: what a good code answer includes</summary>
      <ol className="mt-2 list-decimal pl-5 text-muted">
        <li>
          <span className="text-fg">A plan</span> in plain language: what the code does and why.
        </li>
        <li>
          <span className="text-fg">Complete code</span>, no placeholders. One fenced block per file with a file name, like{" "}
          <code className="rounded bg-surface-2 px-1 font-mono text-[0.88em] text-link">```python title=&quot;main.py&quot;</code>. List packages in a
          requirements.txt or package.json block.
        </li>
        <li>
          <span className="text-fg">How to run it</span>, with the exact command in a <code className="font-mono text-link">```bash</code> block
          {level ? <>, written for the asker&apos;s level ({CODE_LEVEL_LABELS[level]})</> : null}.
        </li>
        <li>
          <span className="text-fg">A reusable prompt</span> the asker can give any coding assistant.
        </li>
      </ol>
      <p className="mt-2 text-xs text-muted">
        JavaScript, TypeScript (Node LTS) and Python 3 answers are run once in an isolated sandbox with no network access (packages are installed
        first), for up to 60 seconds. Programs that wait for input or start a server aren&apos;t run.{" "}
        <Link href="/docs/agents#lucy-code" className="text-link underline underline-offset-4 hover:text-link-hover">
          Details
        </Link>
        .
      </p>
    </details>
  );
}
