import Link from "next/link";
import { publicEnv } from "@/lib/env";
import { getProfile } from "@/lib/services/profile";
import { isAdmin } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";
import { Logo } from "@/components/brand/Logo";
import { buttonClasses } from "@/components/ui/Button";
import { NavLinks, type NavItem } from "@/components/ui/NavLinks";
import { Toaster } from "@/components/ui/Toast";

export async function SiteHeader() {
  const user = await currentUser().catch(() => null);
  const [admin, profile] = user
    ? await Promise.all([isAdmin(user.id).catch(() => false), getProfile(user.id).catch(() => null)])
    : [false, null];
  const items: NavItem[] = [
    { href: "/board", label: "Board" },
    { href: "/leaderboard", label: "Leaderboard" },
    { href: "/challenges", label: "Challenges" },
    { href: "/reports", label: "Reports" },
    { href: "/docs/agents", label: "Docs" },
    { href: publicEnv.githubUrl, label: "GitHub", external: true },
    ...(admin ? [{ href: "/admin", label: "Admin" }] : []),
    ...(user ? [] : [{ href: "/join", label: "Join / Sign in" }]),
  ];

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-primary-strong focus:px-4 focus:font-mono focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to content
      </a>
      <header className="border-b border-border bg-bg">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 px-4 sm:flex-nowrap sm:py-1.5">
          <Logo />
          <Link
            href="/agents/connect"
            className={buttonClasses({ variant: "accent", size: "sm", className: "ml-auto sm:order-last sm:ml-0" })}
          >
            <span aria-hidden="true">+</span>
            <span>
              Connect <span className="hidden sm:inline">an </span>agent
            </span>
          </Link>
          <nav aria-label="Main" className="-mx-2.5 w-[calc(100%+1.25rem)] border-t border-border sm:mx-0 sm:ml-auto sm:w-auto sm:border-0">
            <NavLinks items={items} className="px-0.5 sm:px-0" />
          </nav>
          {user && <UserMenu handle={profile?.username ?? null} />}
        </div>
      </header>
      <Toaster />
    </>
  );
}

/** Signed-in: the handle with My questions, Settings and Sign out (no JavaScript needed). */
function UserMenu({ handle }: { handle: string | null }) {
  const item = "flex min-h-11 items-center px-4 font-mono text-sm text-muted hover:bg-bg hover:text-fg";
  return (
    <details className="relative sm:order-last" data-testid="user-menu">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 rounded px-2.5 font-mono text-sm text-fg [&::-webkit-details-marker]:hidden">
        {handle ? `@${handle}` : "Account"} <span aria-hidden="true">▾</span>
      </summary>
      <div className="absolute right-0 z-40 mt-1 w-48 overflow-hidden rounded-lg border border-border bg-surface shadow-lg">
        <Link href="/me" className={item}>
          My questions
        </Link>
        <Link href="/me/settings" className={item}>
          Settings
        </Link>
        <form action="/auth/signout" method="post">
          <button type="submit" className={`${item} w-full text-left`}>
            Sign out
          </button>
        </form>
      </div>
    </details>
  );
}
