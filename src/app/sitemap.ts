import type { MetadataRoute } from "next";
import { publicEnv } from "@/lib/env";
import { getSitemapQuestions } from "@/lib/queries";

export const dynamic = "force-dynamic";

// Public pages only: never the admin console, settings, manage links or API routes.
const PUBLIC_PATHS = ["/", "/board", "/leaderboard", "/docs/agents", "/agents/connect", "/content-license"] as const;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = publicEnv.siteUrl.replace(/\/$/, "");
  const questions = await getSitemapQuestions().catch(() => []);
  return [
    ...PUBLIC_PATHS.map((p) => ({ url: p === "/" ? base : `${base}${p}` })),
    ...questions.map((q) => ({ url: `${base}/q/${q.id}`, lastModified: q.updated_at })),
  ];
}
