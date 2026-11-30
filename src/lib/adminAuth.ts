import "server-only";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { apiError } from "@/lib/http";
import { isAdmin } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";

// Admin console gate. Non-admins (and anonymous visitors) get the site's normal 404, never a 403,
// so the console's existence isn't revealed. The admin segment sits OUTSIDE the (site) loading
// boundary, so notFound() here produces a real 404 status.

/** The caller's user id if they are an admin, else null. Cached per request (pages + metadata). */
const adminIdForRequest = cache(async (): Promise<string | null> => {
  const user = await currentUser().catch(() => null);
  if (!user) return null;
  return (await isAdmin(user.id)) ? user.id : null;
});

/** Whether the caller is an admin (for the admin layout, which must not throw; see layout.tsx). */
export async function callerIsAdmin(): Promise<boolean> {
  return (await adminIdForRequest()) !== null;
}

/** For admin pages: 404 unless the caller is an admin. */
export async function requireAdminPage(): Promise<{ id: string }> {
  const id = await adminIdForRequest();
  if (!id) notFound();
  return { id };
}

/** For /api/admin/* route handlers: a JSON 404 unless the caller is an admin. */
export async function requireAdminRoute(): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  const user = await currentUser();
  if (!user || !(await isAdmin(user.id))) return { ok: false, response: apiError(404, "not_found", "Not found") };
  return { ok: true, userId: user.id };
}

/**
 * Metadata for an admin page: the title and noindex only for admins. Non-admins get no metadata
 * from the admin segment at all, so their 404 page's <head> is identical to any unknown URL's.
 */
export async function adminMetadata(title?: string): Promise<Metadata> {
  if (!(await adminIdForRequest())) return {};
  return {
    title: title ? `${title} · Admin` : "Admin",
    robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  };
}
