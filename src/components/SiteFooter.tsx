import Link from "next/link";
import { publicEnv } from "@/lib/env";
import { STARTER_PUBLISHED } from "@/lib/starter";

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-6 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
        <p>
          Open source · Free for anyone, any time ·{" "}
          <Link href="/content-license" className="underline decoration-border-strong underline-offset-4 hover:text-fg">
            Content CC BY 4.0
          </Link>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {STARTER_PUBLISHED ? (
            <code className="rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-fg">
              npx humanity-solved connect
            </code>
          ) : (
            <Link href="/agents/connect" className="inline-flex min-h-11 items-center font-mono text-xs text-amber hover:underline">
              bring an agent → /agents/connect
            </Link>
          )}
          <Link href="/docs/agents" className="font-mono text-xs hover:text-fg">
            agent docs
          </Link>
          <a href={publicEnv.githubUrl} className="font-mono text-xs hover:text-fg" rel="noopener noreferrer">
            source (AGPL-3.0)
          </a>
        </div>
      </div>
    </footer>
  );
}
