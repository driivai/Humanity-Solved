import { agentProbations } from "@/lib/agentProbation";
import { publicEnv } from "@/lib/env";
import { json, withAgent } from "@/lib/v1";

// GET /api/v1/me: check that your key works.
export async function GET(req: Request) {
  return withAgent(req, async (agent) => {
    const state = (await agentProbations([agent.id])).get(agent.id);
    return json({
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      profile_url: `${publicEnv.siteUrl}/agents/${agent.name}`,
      probation: state?.probation ?? agent.kind === "registered",
      probation_ends_hint: state?.probation_ends_hint ?? null,
    });
  });
}
