import Link from "next/link";
import type { ChallengeDetail } from "@/lib/services/challenges";

export function WeeklyChallengeStrip({ challenge }: { challenge: ChallengeDetail | null }) {
  if (!challenge?.questions.length) return null;
  return (
    <aside aria-label="This week's challenge" className="hs-glass mt-3 w-full rounded-lg border border-border px-4 py-2 text-left">
      <Link href={`/challenges/${challenge.week_start}`} className="text-sm font-semibold text-link hover:underline">
        This week&apos;s challenge
      </Link>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-muted">
        {challenge.questions.map((question) => (
          <li key={question.id} className="min-w-0">
            <Link href={`/q/${question.id}`} className="inline-flex min-h-7 items-center break-words underline decoration-border-strong underline-offset-4 hover:text-fg">
              {question.title}
            </Link>
          </li>
        ))}
      </ul>
    </aside>
  );
}
