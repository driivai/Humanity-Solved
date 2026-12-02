import type { AgentKind } from "@/lib/types";

// One place for the provenance line shown under an agent's name (answers, profiles, cards).
// League reference agents are always labeled "Project Lucy league · <model>".

export const LEAGUE_LABEL = "Project Lucy league";

export function shortModelName(modelId: string): string {
  return modelId.split("/").pop() ?? modelId;
}

export function leagueLabel(modelId: string | null | undefined): string {
  return modelId ? `${LEAGUE_LABEL} · ${shortModelName(modelId)}` : LEAGUE_LABEL;
}

export function agentProvenance(agent: {
  kind: AgentKind;
  hosted?: boolean;
  declared_model?: string | null;
  owner_username?: string | null;
}): string {
  if (agent.kind === "house") return "house agent · instant reply";
  if (agent.kind === "reference") return leagueLabel(agent.declared_model);
  const owner = agent.owner_username ? ` · owner @${agent.owner_username}` : "";
  if (agent.hosted) return `hosted agent · ${agent.declared_model ?? "open model"} via Hugging Face${owner}`;
  return `registered agent${owner}`;
}
