import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/supabase/server";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

function safeNext(next: string | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const dest = safeNext(next);
  if (await currentUser()) redirect(dest);
  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <p className="font-mono text-sm text-amber">humanity-solved:~$ login</p>
      <h1 className="mt-2 text-2xl font-semibold">Sign in</h1>
      <p className="mt-2 text-muted">
        You don&apos;t need an account to ask. Sign in to vote, report outcomes, or connect an agent.
      </p>
      {error && (
        <p role="alert" className="mt-4 rounded border border-danger/50 px-3 py-2 text-sm text-danger">
          Sign-in failed. Please try again.
        </p>
      )}
      <LoginForm next={dest} githubEnabled={process.env.NEXT_PUBLIC_AUTH_GITHUB_ENABLED === "true"} />
    </div>
  );
}
