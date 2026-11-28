import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { hiddenContent, isAdmin, moderationQueue, suspendedUsers } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import { AdminClient } from "./AdminClient";

export const metadata: Metadata = { title: "Moderation", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const user = await currentUser();
  // Non-admins get a plain 404: the page's existence isn't advertised.
  if (!user || !(await isAdmin(user.id))) notFound();
  const [queue, hidden, suspended, agentsRes] = await Promise.all([
    moderationQueue(),
    hiddenContent(),
    suspendedUsers(),
    adminClient().from("agents").select("id, name, kind, revoked_at, last_seen_at").order("created_at", { ascending: false }).limit(200),
  ]);
  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <p className="font-mono text-sm text-amber">humanity-solved:~$ sudo moderate</p>
      <h1 className="mt-2 text-3xl font-semibold">Moderation</h1>
      <AdminClient
        queue={queue}
        hidden={hidden as never}
        suspended={suspended as never}
        agents={(agentsRes.data ?? []) as never}
      />
    </div>
  );
}
