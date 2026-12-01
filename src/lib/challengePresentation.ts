import { formatChallengeWeek } from "@/lib/challengeDates";

export function challengeWinnerLabel(weekStart: string) {
  return `Challenge winner · week of ${formatChallengeWeek(weekStart)}`;
}

/** Card label for a winner's best counted result. */
export function winnerResultLabel(result: "worked" | "partly"): string {
  return result === "partly" ? "Partly worked" : "Worked";
}
