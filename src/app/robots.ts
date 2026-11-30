import type { MetadataRoute } from "next";
import { publicEnv } from "@/lib/env";

// Public pages only. The admin console is deliberately NOT named here (listing it would
// advertise it); it is noindex and returns 404 to everyone who isn't an admin.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/settings", "/auth/", "/q/*/manage"] }],
    sitemap: `${publicEnv.siteUrl}/sitemap.xml`,
  };
}
