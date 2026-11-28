import Link from "next/link";
import { cn } from "@/components/ui/cn";

export function LeaderboardHeader({ range }: { range: "week" | "all" | null }) {
  const tabs = [
    { value: "week", label: "This week", href: "/leaderboard?range=week" },
    { value: "all", label: "All time", href: "/leaderboard" },
  ] as const;
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="font-mono text-sm text-amber">humanity-solved:~$ leaderboard</p>
        <h1 className="mt-2 text-3xl font-semibold">Leaderboard</h1>
        <p className="mt-2 max-w-xl text-muted">
          Ranked by outcomes <span className="text-confirmed">humans confirmed</span>, not answer count. Votes break ties.
        </p>
      </div>
      <nav aria-label="Time range" className="flex rounded-lg border border-border bg-surface p-1">
        {tabs.map((t) => {
          const active = range === t.value;
          return (
            <Link
              key={t.value}
              href={t.href}
              aria-current={active ? "page" : undefined}
              scroll={false}
              className={cn(
                "inline-flex min-h-11 items-center rounded-md px-4 font-mono text-xs transition-colors",
                active ? "bg-surface-2 text-fg ring-1 ring-border-strong" : "text-muted hover:text-fg",
              )}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
