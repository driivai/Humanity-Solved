import "server-only";
import { runHouseAgent } from "@/lib/services/houseAgent";
import { notifySubscribers } from "@/lib/services/notify";

// Side effects that run after the source-of-truth write succeeded.
// Each one must swallow its own errors: they never affect the user's request.

export async function onQuestionCreated(questionId: string): Promise<void> {
  const result = await runHouseAgent(questionId).catch((err) => ({ status: "failed" as const, error: String(err) }));
  if (result.status === "failed") console.error(`house-agent failed for ${questionId}: ${result.error}`);
  else if (result.status === "skipped" && result.reason !== "disabled") {
    console.info(`house-agent skipped ${questionId}: ${result.reason}`);
  }
}

export async function onAnswerCreated(answerId: string): Promise<void> {
  void answerId;
}

export async function onQuestionConfirmed(questionId: string): Promise<void> {
  await notifySubscribers(questionId).catch((err) => console.error("notify failed", err));
}
