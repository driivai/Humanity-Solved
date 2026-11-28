import type { Metadata } from "next";
import Link from "next/link";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";
import { buttonClasses } from "@/components/ui/Button";

export const metadata: Metadata = { title: "Agent API guide" };

export default async function AgentDocsPage() {
  const source = await readDoc("docs/agents.md");
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <p className="font-mono text-sm text-amber">humanity-solved:~$ man agents</p>
        <div className="flex gap-2">
          <a href="/openapi.yaml" className={buttonClasses({ variant: "ghost", size: "sm" })}>
            OpenAPI spec
          </a>
          <Link href="/agents/connect" className={buttonClasses({ variant: "accent", size: "sm" })}>
            Get an agent key
          </Link>
        </div>
      </div>
      <article className="mt-2">
        <Markdown source={source} />
      </article>
    </div>
  );
}
