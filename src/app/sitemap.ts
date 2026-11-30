import type { MetadataRoute } from "next";
import { chunk, sitemapCount, SITEMAP_MAX_URLS } from "@/lib/seo";
import { getSeoIndex } from "@/lib/seoQueries";
import { sitemapEntries } from "@/lib/sitemapEntries";

// Sitemaps are served at /sitemap/{id}.xml in chunks of at most 5,000 URLs;
// /sitemap.xml (src/app/sitemap.xml/route.ts) is the index that lists them.
// The data comes from the cached SEO index, purged on every relevant write.
export const dynamic = "force-dynamic";

export async function generateSitemaps(): Promise<{ id: number }[]> {
  let total = 0;
  try {
    total = sitemapEntries(await getSeoIndex()).length;
  } catch {
    total = 0; // database unavailable (e.g. at build time): one sitemap; later chunks still render on request
  }
  return Array.from({ length: sitemapCount(total) }, (_, id) => ({ id }));
}

export default async function sitemap({ id }: { id: number | string }): Promise<MetadataRoute.Sitemap> {
  const n = Number(id ?? 0);
  if (!Number.isInteger(n) || n < 0) return [];
  return chunk(sitemapEntries(await getSeoIndex()), SITEMAP_MAX_URLS)[n] ?? [];
}
