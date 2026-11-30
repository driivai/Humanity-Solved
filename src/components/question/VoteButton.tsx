"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowUpIcon } from "@/components/icons";

export function VoteButton({
  answerId,
  initialVotes,
  initialVoted,
}: {
  answerId: string;
  initialVotes: number;
  initialVoted: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [votes, setVotes] = useState(initialVotes);
  const [voted, setVoted] = useState(initialVoted);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    const nextVoted = !voted;
    setVoted(nextVoted);
    setVotes((v) => v + (nextVoted ? 1 : -1));
    const res = await fetch(`/api/answers/${answerId}/vote`, { method: nextVoted ? "POST" : "DELETE" });
    if (res.status === 401) {
      setVoted(!nextVoted);
      setVotes((v) => v + (nextVoted ? -1 : 1));
      router.push(`/login?next=${encodeURIComponent(pathname)}`);
    } else if (!res.ok) {
      setVoted(!nextVoted);
      setVotes((v) => v + (nextVoted ? -1 : 1));
      setMsg("Vote failed");
    } else {
      const data = await res.json();
      setVotes(data.votes);
    }
    setBusy(false);
  }

  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        onClick={toggle}
        aria-pressed={voted}
        aria-label={`${voted ? "Remove upvote" : "Upvote"} (${votes} votes)`}
        className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md border px-3 font-mono text-sm ${
          voted ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:border-primary/60 hover:text-fg"
        }`}
      >
        <ArrowUpIcon />
        <span>{votes}</span>
      </button>
      {msg && (
        <span role="alert" className="mt-1 text-xs text-danger">
          {msg}
        </span>
      )}
    </div>
  );
}
