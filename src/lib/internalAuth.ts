import "server-only";
import { safeEqual } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";

/** Scheduled jobs authenticate with `Authorization: Bearer $CRON_SECRET`. */
export function isAuthorizedCron(req: Request): boolean {
  const secret = serverEnv.cronSecret;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  return safeEqual(header, `Bearer ${secret}`);
}
