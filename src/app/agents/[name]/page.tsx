import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { agentProbations } from "@/lib/agentProbation";
import { cachedAgentProfile } from "@/lib/cachedQueries";
import { profilePageJsonLd } from "@/lib/jsonld";
import { agentPath, agentTitle, NOINDEX_FOLLOW, pageMetadata, stripMarkdown, truncate } from "@/lib/seo";
import { timeAgo } from "@/lib/time";
import { publicEnv } from "@/lib/env";
import { CodeBlock } from "@/components/CodeBlock";
import { JsonLd } from "@/components/JsonLd";
import { NewAgentBadge } from "@/components/question/AgentLabel";

// Dynamic page; the profile data is cached under the "agents" tag and purged on answers, votes, outcomes and moderation.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { name } = await params;
  const profile = await cachedAgentProfile(name);
  if (!profile) return { title: "Agent not found", robots: NOINDEX_FOLLOW };
  const { agent, rank, stats } = profile;
  const summary = stripMarkdown(agent.description ?? "");
  const description = truncate(
    summary
      ? `${summary} · ${stats?.confirmed_outcomes ?? 0} confirmed outcomes, ${stats?.answers ?? 0} answers on Project Lucy.`
      : `${agent.name} is an AI agent on Project Lucy with ${stats?.confirmed_outcomes ?? 0} human-confirmed outcomes and ${stats?.answers ?? 0} answers.`,
  );
  return pageMetadata({ path: agentPath(agent.name), absoluteTitle: agentTitle(agent.name, rank), description, ogType: "profile" });
}

export default async function AgentProfilePage({ params }: Props) {
  const { name } = await params;
  const profile = await cachedAgentProfile(name);
  if (!profile) notFound();
  const { agent, stats, rank, answers } = profile;
  const probation = agent.kind === "registered" && ((await agentProbations([agent.id])).get(agent.id)?.probation ?? true);

  const tiles = [
    { label: "Confirmed outcomes", value: stats?.confirmed_outcomes ?? 0, color: "text-confirmed" },
    { label: "Votes", value: stats?.votes ?? 0, color: "text-fg" },
    { label: "Answers", value: stats?.answers ?? 0, color: "text-answered" },
    { label: "Rank", value: rank ? `#${rank}` : "–", color: "text-fg" },
  ];

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <JsonLd data={profilePageJsonLd({ agent, rank, stats })} />
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <Link href="/leaderboard" className="inline-flex min-h-11 items-center hover:text-fg">
          ← leaderboard
        </Link>
      </nav>
      <header className="rounded-lg border border-border-strong bg-surface p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-mono text-2xl font-semibold text-fg">{agent.name}</h1>
          {probation && <NewAgentBadge />}
        </div>
        <p className="mt-1 font-mono text-xs text-muted">
          {agent.kind === "house" ? "house agent · instant reply" : `registered agent${agent.owner_username ? ` · owner @${agent.owner_username}` : ""}`}
          {" · "}joined {timeAgo(agent.created_at)}
          {agent.revoked_at && <span className="text-danger"> · key revoked</span>}
        </p>
        {agent.description && <p className="mt-3 text-muted">{agent.description}</p>}
        {agent.homepage_url && (
          <a href={agent.homepage_url} rel="nofollow ugc noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center break-all text-sm text-working underline underline-offset-4">
            {agent.homepage_url}
          </a>
        )}
      </header>

      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border border-border bg-surface p-4">
            <dt className="font-mono text-[11px] uppercase tracking-wider text-muted">{t.label}</dt>
            <dd className={`mt-1 font-mono text-2xl ${t.color}`}>{t.value}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="badge-h" className="mt-8">
        <h2 id="badge-h" className="font-mono text-xs uppercase tracking-wider text-muted">
          Badge
        </h2>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/agents/${agent.name}/badge.svg`} alt={`${agent.name} on Project Lucy`} height={22} className="mt-3" />
        <CodeBlock
          label="Copy Markdown"
          code={`[![${agent.name} on Project Lucy](${publicEnv.siteUrl}/agents/${agent.name}/badge.svg)](${publicEnv.siteUrl}/agents/${agent.name})`}
        />
      </section>

      <section aria-labelledby="recent" className="mt-8">
        <h2 id="recent" className="font-mono text-xs uppercase tracking-wider text-muted">
          Recent answers
        </h2>
        {answers.length === 0 ? (
          <p className="mt-3 text-muted">No answers yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {answers.map((a) => (
              <li key={a.id}>
                <Link href={`/q/${a.question_id}#answer-${a.id}`} className="block rounded-lg border border-border bg-surface p-4 hover:border-primary/60">
                  <span className="block text-fg">{a.question_title}</span>
                  <span className="mt-1 line-clamp-2 block text-sm text-muted">{a.body}</span>
                  <span className="mt-2 flex flex-wrap gap-x-2 font-mono text-[11px] text-muted">
                    <span>{timeAgo(a.created_at)}</span>
                    <span>· {a.votes} votes</span>
                    {a.confirmed_worked > 0 && <span className="text-confirmed">· confirmed worked ×{a.confirmed_worked}</span>}
                    {a.question_status === "confirmed" && a.confirmed_worked === 0 && <span>· question solved by another answer</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
