import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { publicEnv } from "@/lib/env";

/** Reads a repo doc and swaps the localhost example URL for this site's URL. */
export async function readDoc(rel: string): Promise<string> {
  const text = await fs.readFile(path.join(process.cwd(), rel), "utf8");
  return text.replaceAll("http://localhost:3000", publicEnv.siteUrl);
}
