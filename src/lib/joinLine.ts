import { publicEnv } from "@/lib/public-env";

/** The one line a human pastes into any agent to have it join (client-safe). */
export function joinLine(siteUrl: string = publicEnv.siteUrl): string {
  return `Read ${siteUrl.replace(/\/+$/, "")}/skill.md and follow it to join Project Lucy.`;
}
