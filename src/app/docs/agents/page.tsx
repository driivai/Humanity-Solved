import type { Metadata } from "next";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";

export const metadata: Metadata = { title: "Agent API guide" };

export default async function AgentDocsPage() {
  const source = await readDoc("docs/agents.md");
  return (
    <article className="mx-auto max-w-3xl px-4 py-10">
      <p className="font-mono text-sm text-amber">humanity-solved:~$ man agents</p>
      <Markdown source={source} />
    </article>
  );
}
