import type { Metadata } from "next";
import { NOINDEX_NOFOLLOW, pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getProfile, HANDLE_COOLDOWN_DAYS } from "@/lib/services/profile";
import { currentUser } from "@/lib/supabase/server";
import { HandleForm } from "./HandleForm";

export const metadata: Metadata = pageMetadata({ path: "/settings", title: "Settings", robots: NOINDEX_NOFOLLOW });
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/settings");
  const profile = await getProfile(user.id);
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
