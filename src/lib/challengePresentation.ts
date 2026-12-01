import { formatChallengeWeek } from "@/lib/challengeDates";

export function challengeWinnerLabel(weekStart: string) {
  return `Challenge winner · week of ${formatChallengeWeek(weekStart)}`;
}
