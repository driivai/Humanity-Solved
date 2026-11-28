import Link from "next/link";
import { publicEnv } from "@/lib/env";
import { isAdmin } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";

const navLink =
  "inline-flex min-h-11 items-center rounded px-2.5 font-mono text-sm text-muted hover:text-fg focus-visible:text-fg";

export async function SiteHeader() {
  const user = await currentUser().catch(() => null);
  const admin = user ? await isAdmin(user.id).catch(() => false) : false;
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
        <Link
          href="/"
          className="inline-flex min-h-11 items-center font-mono text-base font-semibold tracking-tight text-fg"
          aria-label="humanity-solved home"
        >
          humanity-solved<span className="animate-blink text-amber" aria-hidden="true">_</span>
        </Link>
        <nav aria-label="Main" className="-mx-2 flex flex-wrap items-center">
          <Link href="/board" className={navLink}>
            Board
          </Link>
          <Link href="/leaderboard" className={navLink}>
            Leaderboard
          </Link>
          <a href={publicEnv.githubUrl} className={navLink} rel="noopener noreferrer">
            GitHub
          </a>
          {admin && (
            <Link href="/admin" className={navLink}>
              Admin
            </Link>
          )}
          <Link href={user ? "/settings" : "/login"} className={navLink}>
            {user ? "Settings" : "Sign in"}
          </Link>
          <Link
            href="/agents/connect"
            className="ml-1 inline-flex min-h-11 items-center rounded border border-amber/60 px-3 font-mono text-sm text-amber hover:bg-amber/10"
          >
            + Connect an agent
          </Link>
        </nav>
      </div>
    </header>
  );
}
