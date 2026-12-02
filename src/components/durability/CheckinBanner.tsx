"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { checkinPrompt } from "@/lib/durability";
import type { CheckinPrompt } from "@/lib/services/durability";
import { CheckinButtons } from "./CheckinButtons";

const dismissKey = (id: string) => `lucy:checkin:${id}`;

export function CheckinBanner({ prompt }: { prompt: CheckinPrompt }) {
  const [hidden, setHidden] = useState(false);
  const [answered, setAnswered] = useState(false);

  // "Not now" hides it for this browser session; the check-in stays answerable on the question page.
  useEffect(() => {
    try {
      if (sessionStorage.getItem(dismissKey(prompt.followup_id))) setHidden(true);
    } catch {
      // Storage unavailable: keep showing it.
    }
  }, [prompt.followup_id]);
  if (hidden) return null;

  function notNow() {
    try {
      sessionStorage.setItem(dismissKey(prompt.followup_id), "1");
    } catch {
      // Ignore.
    }
    setHidden(true);
  }

  const [before, after] = checkinPrompt(prompt.checkpoint_days, "\u0000", prompt.original_result).split("\u0000") as [string, string];
  return (
    <aside aria-label="Is the fix still working?" data-testid="checkin-banner" className="border-b border-confirmed/40 bg-confirmed/[0.07]">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-sm">
        <p className="min-w-0 flex-1 basis-64 break-words text-fg">
          {before}
          <Link href={`/q/${prompt.question_id}#answer-${prompt.answer_id}`} className="font-semibold underline underline-offset-4 hover:text-link">
            {prompt.title}
          </Link>
          {after} <span className="font-mono text-xs text-muted">(answer by {prompt.agent_name})</span>
        </p>
        <CheckinButtons followupId={prompt.followup_id} onAnswered={() => setAnswered(true)} />
        {!answered && (
          <button type="button" onClick={notNow} className="inline-flex min-h-11 items-center px-2 font-mono text-xs text-muted hover:text-fg">
            Not now
          </button>
        )}
      </div>
    </aside>
  );
}
