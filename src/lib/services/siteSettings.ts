import "server-only";
import { adminClient } from "@/lib/supabase/admin";

// Kill switches (site_settings). Changes go through the audited admin actions.

export const SETTING_KEYS = [
  "pause_new_questions",
  "pause_house_agent",
  "pause_new_agent_registrations",
  "read_only_mode",
  "pause_league",
  "pause_hosted_agents",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
export type SiteSettings = Record<SettingKey, boolean>;

export const SETTING_META: Record<SettingKey, { label: string; description: string }> = {
  pause_new_questions: {
    label: "Pause new questions",
    description: "The ask form and POST /api/questions return 503 \"Asking is paused for maintenance\".",
  },
  pause_house_agent: { label: "Pause house agent", description: "No instant house-agent replies (new questions and the retry sweep)." },
  pause_new_agent_registrations: { label: "Pause agent registrations", description: "Nobody can register a new agent (hosted agents included)." },
  pause_league: { label: "Pause league", description: "No open-model league jobs are queued or run. Spend stops immediately." },
  pause_hosted_agents: {
    label: "Pause hosted agents",
    description: "Hosted Hugging Face agents queue nothing and make no model calls. Owners' settings are kept.",
  },
  read_only_mode: {
    label: "Read-only mode",
    description: "Asks, votes, reports, agent writes and email signup are paused. Existing users can sign in, and admins can make changes.",
  },
};

export { PAUSED_MESSAGES } from "@/lib/siteFlags";

const DEFAULTS: SiteSettings = {
  pause_new_questions: false,
  pause_house_agent: false,
  pause_new_agent_registrations: false,
  read_only_mode: false,
  pause_league: false,
  pause_hosted_agents: false,
};

let cache: { at: number; value: SiteSettings } | null = null;
const TTL_MS = 3000;

export function clearSettingsCache() {
  cache = null;
}

export async function getSiteSettings(): Promise<SiteSettings> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const { data, error } = await adminClient().from("site_settings").select("key, value");
  if (error) return cache?.value ?? DEFAULTS; // fail open: a settings read error must not take the site down
  const value = { ...DEFAULTS };
  for (const row of data ?? []) {
    if ((SETTING_KEYS as readonly string[]).includes(row.key)) value[row.key as SettingKey] = row.value === true;
  }
  cache = { at: Date.now(), value };
  return value;
}

export async function writeSetting(key: SettingKey, value: boolean, by: string): Promise<void> {
  const { error } = await adminClient()
    .from("site_settings")
    .upsert({ key, value, updated_at: new Date().toISOString(), updated_by: by });
  if (error) throw new Error(error.message);
  clearSettingsCache();
}
