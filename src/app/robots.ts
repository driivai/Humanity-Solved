import type { MetadataRoute } from "next";
import { publicEnv } from "@/lib/env";
import { robotsFor } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  return robotsFor(process.env, publicEnv.siteUrl);
}
