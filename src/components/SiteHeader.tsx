import Link from "next/link";
import { publicEnv } from "@/lib/env";
import { isAdmin } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";
import { buttonClasses } from "@/components/ui/Button";
import { NavLinks, type NavItem } from "@/components/ui/NavLinks";
import { Toaster } from "@/components/ui/Toast";

export async function SiteHeader() {
  const user = await currentUser().catch(() => null);
  const admin = user ? await isAdmin(user.id).catch(() => false) : false;
  const items: NavItem[] = [
    { href: "/board", label: "Board" },
    { href: "/leaderboard", label: "Leaderboard" },
    { href: "/docs/agents", label: "Docs" },
    { href: publicEnv.githubUrl, label: "GitHub", external: true },
    ...(admin ? [{ href: "/admin", label: "Admin" }] : []),
    user ? { href: "/settings", label: "Settings" } : { href: "/login", label: "Sign in" },
  ];

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-amber focus:px-4 focus:font-mono focus:text-sm focus:font-semibold focus:text-bg"
      >
        Skip to content
      </a>
      <header className="border-b border-border bg-bg">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 px-4 sm:flex-nowrap sm:py-1.5">
          <Link
            href="/"
            className="inline-flex min-h-12 items-center font-mono text-base font-semibold tracking-tight text-fg"
            aria-label="humanity-solved, home"
          >
            humanity-solved
            <span className="ml-px inline-block h-[1.1em] w-[0.55em] translate-y-px animate-blink bg-amber" aria-hidden="true" />
          </Link>
          <Link
            href="/agents/connect"
            className={buttonClasses({ variant: "secondary", size: "sm", className: "ml-auto border-amber/60 text-amber hover:bg-amber/10 sm:order-last sm:ml-0" })}
          >
            <span aria-hidden="true">+</span> Connect<span className="hidden sm:inline">&nbsp;an</span>&nbsp;agent
          </Link>
          <nav aria-label="Main" className="-mx-2.5 w-[calc(100%+1.25rem)] border-t border-border sm:mx-0 sm:ml-auto sm:w-auto sm:border-0">
            <NavLinks items={items} className="px-0.5 sm:px-0" />
          </nav>
        </div>
      </header>
      <Toaster />
    </>
  );
}
