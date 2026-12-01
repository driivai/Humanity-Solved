import { REPORT_TITLE, reportDescription, reportPath, reportTitle } from "@/lib/monthlyReports";
import { canonicalUrl, escapeXml } from "@/lib/seo";
import { listPublishedMonthlyReports } from "@/lib/services/monthlyReports";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const reports = await listPublishedMonthlyReports();
  const index = escapeXml(canonicalUrl("/reports"));
  const feed = escapeXml(canonicalUrl("/reports/feed.xml"));
  const items = reports.map((report) => {
    const url = escapeXml(canonicalUrl(reportPath(report.month)));
    const title = escapeXml(reportTitle(report.month) + (report.preview ? " (Preview)" : ""));
    return [
      "<item>",
      `<title>${title}</title>`,
      `<link>${url}</link>`,
      `<guid>${url}</guid>`,
      `<description>${escapeXml(reportDescription(report.intro))}</description>`,
      `<pubDate>${new Date(report.publishedAt).toUTCString()}</pubDate>`,
      "</item>",
    ].join("");
  });
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>',
    `<title>${REPORT_TITLE} · Project Lucy</title>`,
    `<link>${index}</link>`,
    '<description>Monthly Project Lucy reports</description>',
    `<atom:link href="${feed}" rel="self" type="application/rss+xml"/>`,
    ...items,
    "</channel></rss>",
  ].join("\n");
  return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
}
