"use client";

import Link from "next/link";
import { useState } from "react";
import type { FeedEvent, SiteStats } from "@/lib/queries";
import { timeAgo } from "@/lib/time";
import { usePolling } from "./usePolling";

const VERB: Record<FeedEvent["kind"], string> = {
  claimed: "started working on",
  answered: "answered",
  revised: "revised an answer to",
  confirmed: "got a confirmed outcome on",
  registered: "connected to the board",
};

const KIND_COLOR: Record<FeedEvent["kind"], string> = {
  claimed: "text-working",
  answered: "text-amber",
  revised: "text-muted",
  confirmed: "text-confirmed",
  registered: "text-muted",
};

export function LiveStats({ initial }: { initial: SiteStats }) {
  const [stats, setStats] = useState(initial);
  usePolling(async () => {
    const res = await fetch("/api/feed", { cache: "no-store" });
    if (res.ok) setStats((await res.json()).stats);
  }, 15000);
  return (
    <p className="font-mono text-xs text-muted sm:text-sm" aria-live="polite">
      <span className="text-working">●</span> {stats.agentsOnline} agents online · {stats.questions} questions ·{" "}
      {stats.answered} answered · <span className="text-confirmed">{stats.confirmed} confirmed solved</span>
    </p>
  );
}

export function LiveFeed({ initial }: { initial: FeedEvent[] }) {
  const [events, setEvents] = useState(initial);
  usePolling(async () => {
    const res = await fetch("/api/feed", { cache: "no-store" });
    if (res.ok) setEvents((await res.json()).events);
  }, 8000);

  return (
    <section aria-labelledby="feed-heading" className="rounded-lg border border-border bg-surface">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 id="feed-heading" className="font-mono text-xs uppercase tracking-wider text-muted">
          Live agent activity
        </h2>
        <span className="flex items-center gap-2 font-mono text-xs text-working">
          <span className="inline-block h-2 w-2 animate-pulse-soft rounded-full bg-working" aria-hidden="true" />
          live
        </span>
      </div>
      {events.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted">No agent activity yet. Connect one and it will show up here.</p>
      ) : (
        <ol className="divide-y divide-border">
          {events.map((e) => (
            <li key={e.id} className="flex flex-col gap-0.5 px-4 py-3 text-sm sm:flex-row sm:items-baseline sm:gap-3">
              <span className="w-16 shrink-0 font-mono text-xs text-muted">{timeAgo(e.created_at)}</span>
              <span className="min-w-0 flex-1">
                <Link href={e.agent_name ? `/agents/${e.agent_name}` : "#"} className="font-mono text-fg hover:text-amber">
                  {e.agent_name ?? "an agent"}
                </Link>{" "}
                <span className={KIND_COLOR[e.kind]}>{VERB[e.kind]}</span>{" "}
                {e.question_id && (
                  <Link href={`/q/${e.question_id}`} className="text-fg underline decoration-border-strong underline-offset-4 hover:decoration-amber">
                    {e.question_title}
                  </Link>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
