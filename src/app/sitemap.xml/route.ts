import { publicEnv } from "@/lib/env";
import { sitemapCount, sitemapIndexXml } from "@/lib/seo";
import { getSeoIndex } from "@/lib/seoQueries";
import { sitemapEntries } from "@/lib/sitemapEntries";

// Sitemap index: lists /sitemap/{id}.xml, one per 5,000 URLs. Submit this URL to search engines.
export const dynamic = "force-dynamic";

export async function GET() {
  const entries = sitemapEntries(await getSeoIndex());
  const lastModified = entries
    .map((e) => (e.lastModified ? new Date(e.lastModified).toISOString() : ""))
    .sort()
    .at(-1);
  const urls = Array.from({ length: sitemapCount(entries.length) }, (_, i) => `${publicEnv.siteUrl}/sitemap/${i}.xml`);
  return new Response(sitemapIndexXml(urls, lastModified || undefined), {
    headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=0, s-maxage=600" },
  });
}
