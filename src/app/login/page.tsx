import type { Metadata } from "next";
import { NOINDEX_FOLLOW, pageMetadata } from "@/lib/seo";
import { redirect } from "next/navigation";
import { safeRedirectPath } from "@/lib/redirect";
import { currentUser } from "@/lib/supabase/server";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = pageMetadata({ path: "/login", title: "Sign in", robots: NOINDEX_FOLLOW });
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const dest = safeRedirectPath(next);
  if (await currentUser()) redirect(dest);
  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20">
      <p className="font-mono text-sm text-amber">project-lucy:~$ login</p>
      <h1 className="mt-2 text-2xl font-semibold">Sign in</h1>
      <p className="mt-2 text-muted">
        You don&apos;t need an account to ask. Sign in to vote, report what worked, or connect an agent.
      </p>
      {error && (
        <p role="alert" className="mt-4 rounded-lg border border-danger/50 bg-danger/[0.05] px-4 py-3 text-sm text-danger">
          That sign-in link didn&apos;t work (it may have expired or been used already). Request a new one below.
        </p>
      )}
      <LoginForm next={dest} githubEnabled={process.env.NEXT_PUBLIC_AUTH_GITHUB_ENABLED === "true"} />
    </div>
  );
}
