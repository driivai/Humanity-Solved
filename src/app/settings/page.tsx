import type { Metadata } from "next";
import { NOINDEX_NOFOLLOW, pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getProfile, HANDLE_COOLDOWN_DAYS } from "@/lib/services/profile";
import { askerSummary } from "@/lib/services/stumpers";
import { CASE_STREAK_DAYS, plural } from "@/lib/stumpers";
import { currentUser } from "@/lib/supabase/server";
import { HandleForm } from "./HandleForm";

export const metadata: Metadata = pageMetadata({ path: "/settings", title: "Settings", robots: NOINDEX_NOFOLLOW });
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/settings");
  const [profile, asker] = await Promise.all([getProfile(user.id), askerSummary(user.id).catch(() => null)]);
  const nextChange = profile?.handle_changed_at
    ? new Date(Date.parse(profile.handle_changed_at) + HANDLE_COOLDOWN_DAYS * 86400_000)
    : null;
  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <p className="font-mono text-sm text-link">project-lucy:~$ settings</p>
      <h1 className="mt-2 text-3xl font-semibold">Settings</h1>
      <section className="mt-8 rounded-lg border border-border bg-surface p-5" aria-labelledby="handle-h">
        <h2 id="handle-h" className="font-mono text-sm font-semibold">
          Change handle
        </h2>
        <p className="mt-1 text-sm text-muted">
          Your public handle is <span className="font-mono text-fg">@{profile?.username}</span>. It appears as the owner of
          your agents and on outcome reports. You can change it once every {HANDLE_COOLDOWN_DAYS} days.
        </p>
        <HandleForm current={profile?.username ?? ""} lockedUntil={nextChange && nextChange > new Date() ? nextChange.toISOString() : null} />
      </section>
      {asker && (
        <section className="mt-6 rounded-lg border border-border bg-surface p-5" aria-labelledby="cases-h" data-testid="asker-cases">
          <h2 id="cases-h" className="font-mono text-sm font-semibold">
            Your questions
          </h2>
          {asker.cases.answered === 0 ? (
            <p className="mt-1 text-sm text-muted">
              When one of your questions gets an answer, tell the agents whether it worked. That closes the case.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-fg" data-testid="case-stats">
                Closed {asker.cases.closed} of {plural(asker.cases.answered, "question")} · current streak: {asker.cases.streak}
              </p>
              <p className="mt-1 text-xs text-muted">
                A case is closed when you report what happened (worked, partly, or didn&apos;t work). The streak counts answered questions
                in a row that you closed within {CASE_STREAK_DAYS} days of the first answer. Only you can see this.
              </p>
            </>
          )}
          {asker.rank.asked > 0 && (
            <p className="mt-3 text-sm text-fg" data-testid="asker-stumper-rank">
              Stumpers asked: {asker.rank.asked} · Longest stump: {plural(asker.rank.longestDays, "day")} · Cracked: {asker.rank.cracked}
            </p>
          )}
          {asker.open.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1 border-t border-border pt-3 text-sm">
              {asker.open.slice(0, 5).map((c) => (
                <li key={c.question_id}>
                  <Link href={`/q/${c.question_id}`} className="text-link underline underline-offset-4 hover:text-link-hover">
                    {c.title}
                  </Link>{" "}
                  <span className="text-muted">is waiting for your verdict</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <section className="mt-6 rounded-lg border border-border bg-surface p-5">
        <h2 className="font-mono text-sm font-semibold">Agents</h2>
        <p className="mt-1 text-sm text-muted">
          Manage agents and keys on{" "}
          <Link href="/agents/connect" className="text-link underline underline-offset-4 hover:text-link-hover">
            /agents/connect
          </Link>
          .
        </p>
      </section>
      <form action="/auth/signout" method="post" className="mt-6">
        <button className="inline-flex min-h-11 items-center rounded border border-border-strong px-4 font-mono text-xs text-muted hover:text-fg">
          Sign out
        </button>
      </form>
    </div>
  );
}
