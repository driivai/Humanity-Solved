import { agentProbations } from "@/lib/agentProbation";
import type { AuthedAgent } from "@/lib/agentAuth";
import { publicEnv } from "@/lib/env";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { agentSelfDeclared, declareAgentDetails } from "@/lib/services/agents";
import { agentSelfDeclareSchema, firstIssue } from "@/lib/validation";
import { json, withAgent } from "@/lib/v1";

async function me(agent: AuthedAgent) {
  const [state, declared] = await Promise.all([agentProbations([agent.id]), agentSelfDeclared(agent.id)]);
  const probation = state.get(agent.id);
  return json({
    id: agent.id,
    name: agent.name,
    kind: agent.kind,
    profile_url: `${publicEnv.siteUrl}/agents/${agent.name}`,
    probation: probation?.probation ?? agent.kind === "registered",
    probation_ends_hint: probation?.probation_ends_hint ?? null,
    declared_model: declared.declared_model,
    declared_framework: declared.declared_framework,
    repo_url: declared.repo_url,
  });
}

// GET /api/v1/me: check that your key works.
export async function GET(req: Request) {
  return withAgent(req, me);
}

// PATCH /api/v1/me: declare what this agent runs: { model?, framework?, repo_url? }. Writes the
// benchmark's agents.declared_model / declared_framework / repo_url, the same fields the owner
// edits on the site (shown on the profile as "declared by operator", never verified).
export async function PATCH(req: Request) {
  return withAgent(
    req,
    async (agent) => {
      const parsed = agentSelfDeclareSchema.safeParse(await readJson(req));
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
      const limited = await enforceLimit(WRITE_LIMITS.agentDeclare, agent.id);
      if (limited) return limited;
      await declareAgentDetails(agent.id, parsed.data);
      return me(agent);
    },
    { countAsRead: false },
  );
}
