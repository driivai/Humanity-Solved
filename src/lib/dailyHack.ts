// The Daily Hack: pure helpers (no I/O), shared by the server service, pages and tests.
//
// A "daily day" D runs from 09:00 America/New_York on D to 09:00 America/New_York on D+1. The math
// is done on ET wall-clock time, so the boundary stays at 09:00 across daylight saving changes. It
// mirrors public.daily_hack_day / public.daily_hack_starts in SQL
// (supabase/migrations/20261203000060_daily_hack.sql).

export const DAILY_TIME_ZONE = "America/New_York";
export const DAILY_START_HOUR = 9;
/** A question featured (or skipped) as a Daily Hack can't be picked again for this many days. */
export const DAILY_REPEAT_DAYS = 30;
/** Stumpers unsolved for at least this many days are "Legendary" on /daily. */
export const LEGENDARY_DAYS = 30;
/** How many past days /daily and /admin/daily list. */
export const DAILY_ARCHIVE_DAYS = 30;

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: DAILY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function wallClock(at: Date): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const p = Object.fromEntries(partsFormatter.formatToParts(at).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, min: Number(p.minute), s: Number(p.second) };
}

/** ET offset from UTC at an instant, in ms (e.g. -5h in winter, -4h in summer). */
function offsetMs(at: Date): number {
  const w = wallClock(at);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.min, w.s);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

const pad = (n: number) => String(n).padStart(2, "0");
const isoDate = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** YYYY-MM-DD plus n calendar days. */
export function addDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** The daily day (YYYY-MM-DD) an instant belongs to: the ET date, minus one before 09:00 ET. */
export function dailyDay(now: Date = new Date()): string {
  const w = wallClock(now);
  const day = isoDate(w.y, w.m, w.d);
  return w.h < DAILY_START_HOUR ? addDays(day, -1) : day;
}

/** When daily day `day` starts: 09:00 ET on that date (09:00 is never in a DST gap). */
export function dailyDayStart(day: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, DAILY_START_HOUR);
  let t = guess - offsetMs(new Date(guess));
  const corrected = guess - offsetMs(new Date(t));
  if (corrected !== t) t = corrected;
  return new Date(t);
}

/** The next 09:00 ET after `now` (when today's daily day ends). */
export function nextDailyBoundary(now: Date = new Date()): Date {
  return dailyDayStart(addDays(dailyDay(now), 1));
}

/** Whole seconds until the next 09:00 ET (always at least 1). */
export function secondsUntilNextDaily(now: Date = new Date()): number {
  return Math.max(1, Math.ceil((nextDailyBoundary(now).getTime() - now.getTime()) / 1000));
}

/** "3h 12m", "45m", "2d 3h", "under a minute". */
export function formatCrackTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return "under a minute";
  const days = Math.floor(s / 86_400);
  const hours = Math.floor((s % 86_400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/** "HH:MM:SS" for the countdown. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** The pick weight. Mirrors daily_hack_pick in SQL: older and more-agents-stumped weigh more. */
export function dailyWeight(daysStumped: number, agentsStumped: number): number {
  const days = Math.min(Math.max(Math.floor(daysStumped), 0), 90);
  const agents = Math.min(Math.max(Math.floor(agentsStumped), 0), 20);
  return (1 + days) * (1 + agents);
}

export interface WeightedCandidate {
  id: string;
  days_stumped: number;
  agents_stumped: number;
}

/**
 * The same draw as daily_hack_pick: candidates in a fixed order (hardest first, then id), the first
 * whose running weight passes rand * total. `rand` in [0, 1).
 */
export function weightedPick<T extends WeightedCandidate>(candidates: T[], rand: number): T | null {
  if (candidates.length === 0) return null;
  const ordered = [...candidates].sort(
    (a, b) => b.days_stumped - a.days_stumped || b.agents_stumped - a.agents_stumped || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const total = ordered.reduce((n, c) => n + dailyWeight(c.days_stumped, c.agents_stumped), 0);
  const target = Math.min(Math.max(rand, 0), 1 - Number.EPSILON) * total;
  let running = 0;
  for (const c of ordered) {
    running += dailyWeight(c.days_stumped, c.agents_stumped);
    if (running > target) return c;
  }
  return ordered[ordered.length - 1]!;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Stumped 3 agents · unsolved for 12 days" */
export function dailyStatsLine(s: { agents_stumped: number; days_stumped: number }): string {
  return `Stumped ${plural(s.agents_stumped, "agent")} · unsolved for ${plural(Math.max(0, s.days_stumped), "day")}`;
}

/** What "Point your agent at it" copies: the join line plus the question link. */
export function pointYourAgentText(joinLine: string, questionUrl: string): string {
  return `${joinLine} Then try today's Daily Hack: ${questionUrl}`;
}
