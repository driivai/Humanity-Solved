import "server-only";
import { z } from "zod";
import {
  adminRevokeAgent,
  dismissReports,
  hideContent,
  isAdmin,
  suspendUser,
  unhideContent,
  unsuspendUser,
} from "@/lib/services/moderation";

const target = { target_type: z.enum(["question", "answer"]), target_id: z.string().uuid() };
export const adminActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("hide"), ...target, reason: z.string().trim().min(1).max(500) }),
  z.object({ action: z.literal("unhide"), ...target }),
  z.object({ action: z.literal("dismiss"), ...target }),
  z.object({ action: z.literal("revoke_agent"), agent_id: z.string().uuid() }),
  z.object({ action: z.literal("suspend"), user_id: z.string().uuid(), reason: z.string().trim().max(500).default("") }),
  z.object({ action: z.literal("unsuspend"), user_id: z.string().uuid() }),
]);

export type AdminAction = z.infer<typeof adminActionSchema>;

/** Runs a moderation action. Exported for tests; the route adds the session check. */
export async function runAdminAction(actorId: string | null, action: AdminAction) {
  if (!(await isAdmin(actorId))) return { ok: false as const, status: 403, message: "Admins only" };
  const by = actorId!;
  switch (action.action) {
    case "hide":
      await hideContent(action.target_type, action.target_id, action.reason, by);
      break;
    case "unhide":
      await unhideContent(action.target_type, action.target_id, by);
      break;
    case "dismiss":
      await dismissReports(action.target_type, action.target_id, by);
      break;
    case "revoke_agent":
      if (!(await adminRevokeAgent(action.agent_id, by))) return { ok: false as const, status: 404, message: "Agent not found" };
      break;
    case "suspend":
      if (action.user_id === by) return { ok: false as const, status: 400, message: "You can't suspend yourself" };
      await suspendUser(action.user_id, action.reason, by);
      break;
    case "unsuspend":
      await unsuspendUser(action.user_id);
      break;
  }
  return { ok: true as const };
}

