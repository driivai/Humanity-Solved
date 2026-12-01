import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { currentChallengeWeek, formatChallengeWeek, isChallengeWeek } from "@/lib/challengeDates";
import { getAdminChallengeByWeek, listAdminChallenges, searchChallengeQuestions } from "@/lib/services/challenges";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Tag } from "../_components/bits";
import { ChallengeDraftForm } from "./ChallengeDraftForm";

export function generateMetadata() {
  return adminMetadata("Weekly challenges");
}

export const dynamic = "force-dynamic";

const easternDeadline = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

export default async function AdminChallenges({ searchParams }: { searchParams: Promise<{ week?: string; q?: string }> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const week = typeof sp.week === "string" && isChallengeWeek(sp.week) ? sp.week : currentChallengeWeek();
  const search = typeof sp.q === "string" ? sp.q.slice(0, 120).trim() : "";
  const [challenges, challenge] = await Promise.all([listAdminChallenges(), getAdminChallengeByWeek(week)]);
  const editable = !challenge || challenge.status === "draft";
  const matches = editable ? await searchChallengeQuestions(search) : [];
  const now = Date.now();

  return (
    <>
      <AdminHeading title="Weekly challenges">
        Schedule a Monday-to-Sunday challenge in Eastern time. After the week ends, confirmations count for another 72 hours.
      </AdminHeading>
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">Open week</span>
          <input type="date" name="week" defaultValue={week} required
            className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm focus-visible:outline-primary" />
        </label>
        <button className="min-h-11 rounded-md border border-border-strong px-4 font-mono text-sm" type="submit">Open</button>
        {typeof sp.week === "string" && !isChallengeWeek(sp.week) && (
          <p role="alert" className="text-sm text-danger">Choose a Monday for the start of the week.</p>
        )}
      </form>
      {editable ? (
        <ChallengeDraftForm key={challenge?.id ?? week} week={week} draft={challenge}
          search={search} matches={matches} />
      ) : (
        <section className="mb-6 rounded-lg border border-border bg-surface p-4" aria-labelledby="challenge-details-heading">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="challenge-details-heading" className="text-lg font-semibold">{challenge.title}</h2>
            <Tag>{challenge.status === "live" && new Date(challenge.starts_at).getTime() > now ? "scheduled" : challenge.status}</Tag>
          </div>
          <dl className="my-3 grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-muted">Week ends</dt><dd>{easternDeadline.format(new Date(Date.parse(challenge.ends_at) - 60_000))}</dd></div>
            <div><dt className="text-muted">Judging ends</dt><dd>{easternDeadline.format(new Date(challenge.judging_ends_at))}</dd></div>
          </dl>
          <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm">
            {challenge.questions.map((question) => (
              <li key={question.id}><Link href={`/q/${question.id}`} className="text-link underline">{question.title}</Link></li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-3">
            {challenge.status !== "closed" && now >= Date.parse(challenge.ends_at) && (
              <AdminAction label="Close challenge" title="Close this challenge?"
                description="The challenge enters judging after the week ends. Results freeze once the judging deadline passes."
                body={{ action: "close_challenge", challenge_id: challenge.id }} />
            )}
            {now >= new Date(challenge.starts_at).getTime() && (
              <Link href={`/challenges/${challenge.week_start}`} className="text-sm text-link underline">View challenge</Link>
            )}
          </div>
        </section>
      )}
      <h2 className="mb-2 text-lg font-semibold">Challenge weeks</h2>
      <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
        {challenges.length === 0 && <li className="p-3 text-sm text-muted">No challenges yet.</li>}
        {challenges.map((item) => (
          <li id={item.id} key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
            <Link href={`/admin/challenges?week=${item.week_start}`} aria-current={week === item.week_start ? "page" : undefined}
              className="text-sm text-link underline">{formatChallengeWeek(item.week_start)} · {item.title}</Link>
            <Tag>{item.status === "live" && new Date(item.starts_at).getTime() > now ? "scheduled" : item.status}</Tag>
          </li>
        ))}
      </ul>
    </>
  );
}
