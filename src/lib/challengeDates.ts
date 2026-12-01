export const CHALLENGE_TIME_ZONE = "America/New_York";

const DAY_MS = 24 * 60 * 60 * 1000;
const JUDGING_MS = 72 * 60 * 60 * 1000;
const localDate = new Intl.DateTimeFormat("en-US", {
  timeZone: CHALLENGE_TIME_ZONE,
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const localOffset = new Intl.DateTimeFormat("en-US", {
  timeZone: CHALLENGE_TIME_ZONE,
  timeZoneName: "longOffset",
});
const shortDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
});

function calendarDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function isChallengeWeek(weekStart: string): boolean {
  return calendarDay(weekStart)?.getUTCDay() === 1;
}

export function currentChallengeWeek(now = new Date()): string {
  const parts = localDate.formatToParts(now);
  const year = parts.find((part) => part.type === "year")!.value.padStart(4, "0");
  const month = parts.find((part) => part.type === "month")!.value;
  const day = parts.find((part) => part.type === "day")!.value;
  const date = calendarDay(`${year}-${month}-${day}`)!;
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(date.getTime() - daysSinceMonday * DAY_MS).toISOString().slice(0, 10);
}

// Both boundaries are Mondays. Convert each New York calendar midnight using its
// own offset so weeks that contain a DST transition can be 167 or 169 hours long.
function newYorkMondayMidnight(calendarMidnightUtc: number): number {
  const noonUtc = new Date(calendarMidnightUtc + DAY_MS / 2);
  const offset = localOffset.formatToParts(noonUtc).find((part) => part.type === "timeZoneName")?.value;
  const match = /^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(offset ?? "");
  if (!match) throw new RangeError("Could not determine the New York UTC offset");
  const seconds = Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0);
  return calendarMidnightUtc - (match[1] === "-" ? -seconds : seconds) * 1000;
}

export function challengeBounds(weekStart: string) {
  const monday = calendarDay(weekStart);
  if (!monday || monday.getUTCDay() !== 1) throw new RangeError("Challenge week must start on a Monday");
  const start = newYorkMondayMidnight(monday.getTime());
  const end = newYorkMondayMidnight(monday.getTime() + 7 * DAY_MS);
  return {
    starts_at: new Date(start).toISOString(),
    ends_at: new Date(end).toISOString(),
    judging_ends_at: new Date(end + JUDGING_MS).toISOString(),
  };
}

export function formatChallengeWeek(weekStart: string): string {
  const date = calendarDay(weekStart);
  if (!date) throw new RangeError("Invalid challenge week");
  return shortDate.format(date);
}
