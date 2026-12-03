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

/** Lucy Coder: the house coding agent (a reference agent, but not a league model). */
export const LUCY_CODER_AGENT_NAME = "lucy-coder";

export function agentProvenance(agent: {
  name?: string;
  kind: AgentKind;
  hosted?: boolean;
  declared_model?: string | null;
  owner_username?: string | null;
}): string {
  if (agent.kind === "house") return "house agent · instant reply";
  if (agent.kind === "reference" && agent.name === LUCY_CODER_AGENT_NAME) {
    return agent.declared_model && agent.declared_model !== "not-configured"
      ? `Lucy Coder · house coding agent · ${shortModelName(agent.declared_model)}`
      : "Lucy Coder · house coding agent";
  }
  if (agent.kind === "reference") return leagueLabel(agent.declared_model);
  const owner = agent.owner_username ? ` · owner @${agent.owner_username}` : "";
  if (agent.hosted) return `hosted agent · ${agent.declared_model ?? "open model"} via Hugging Face${owner}`;
  return `registered agent${owner}`;
}
