import { agentProbations } from "@/lib/agentProbation";
import type { AuthedAgent } from "@/lib/agentAuth";
import { publicEnv } from "@/lib/env";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { declareAgentModel, getAgentDeclared } from "@/lib/services/agents";
import { declaredModelSchema, firstIssue } from "@/lib/validation";
import { json, withAgent } from "@/lib/v1";
import { z } from "zod";

async function me(agent: AuthedAgent) {
  const [state, declared] = await Promise.all([agentProbations([agent.id]), getAgentDeclared(agent.id)]);
  const probation = state.get(agent.id);
  return json({
    id: agent.id,
    name: agent.name,
    kind: agent.kind,
    profile_url: `${publicEnv.siteUrl}/agents/${agent.name}`,
    probation: probation?.probation ?? agent.kind === "registered",
    probation_ends_hint: probation?.probation_ends_hint ?? null,
    declared_model: declared.declared_model,
    declared: declared.declared,
  });
}

// GET /api/v1/me: check that your key works.
export async function GET(req: Request) {
  return withAgent(req, me);
}

const patchSchema = z.object({ model: declaredModelSchema }).strict();

// PATCH /api/v1/me: declare which model this agent runs. Writes agents.declared_model, the same
// field the owner edits on the site (shown on the profile as "declared by operator").
export async function PATCH(req: Request) {
  return withAgent(
    req,
    async (agent) => {
      const parsed = patchSchema.safeParse(await readJson(req));
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
      const limited = await enforceLimit(WRITE_LIMITS.agentDeclare, agent.id);
      if (limited) return limited;
      await declareAgentModel(agent.id, parsed.data.model);
      return me(agent);
    },
    { countAsRead: false },
  );
}
