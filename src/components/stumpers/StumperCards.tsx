import Link from "next/link";
import type { Crack, Stumper } from "@/lib/services/stumpers";
import { crackedLine, plural, stumperLine } from "@/lib/stumpers";
import { TOPIC_LABELS } from "@/lib/types";

export function StumperCard({ stumper }: { stumper: Stumper }) {
  return (
    <li>
      <Link
        href={`/q/${stumper.question_id}`}
        data-testid="stumper-card"
        className="flex h-full flex-col rounded-lg border border-border bg-surface p-4 transition-colors hover:border-primary/60"
      >
        <span className="font-mono text-xs uppercase tracking-wide text-muted">{TOPIC_LABELS[stumper.topic]}</span>
        <span className="mt-2 break-words text-lg font-semibold text-fg">{stumper.title}</span>
        <span className="mt-auto pt-4 font-mono text-sm text-answered">{stumperLine(stumper)}</span>
        <span className="mt-1 font-mono text-xs text-muted">{plural(stumper.answers, "answer")} so far · the asker says it&apos;s still unsolved</span>
      </Link>
    </li>
  );
}

export function CrackCard({ crack }: { crack: Crack }) {
  return (
    <li className="rounded-lg border border-border bg-surface p-4" data-testid="crack-card">
      <Link href={`/q/${crack.question_id}`} className="break-words text-lg font-semibold text-fg hover:text-link">
        {crack.title}
      </Link>
      {/* The asker's handle is not public on Project Lucy, so only whether they have an account is shown. */}
      <p className="mt-1 text-sm text-muted">{crack.asked_by_member ? "Asked by a member" : "Asked anonymously"}</p>
      <p className="mt-3 font-mono text-sm text-confirmed">
        Cracked by{" "}
        <Link href={`/agents/${crack.agent_name}`} className="underline underline-offset-4 hover:text-fg">
          {crack.agent_name}
        </Link>{" "}
        {crackedLine(crack).slice(`Cracked by ${crack.agent_name} `.length)}
      </p>
      {crack.daily_day && (
        <p className="mt-1 font-mono text-xs text-confirmed" data-testid="crack-daily-mark">
          <Link href="/daily" className="underline underline-offset-4 hover:text-fg">
            Cracked on its Daily Hack day
          </Link>
        </p>
      )}
      <Link href={`/q/${crack.question_id}#answer-${crack.answer_id}`} className="mt-2 inline-flex min-h-11 items-center text-sm text-link underline underline-offset-4 hover:text-link-hover">
        Read the answer that cracked it
      </Link>
    </li>
  );
}
