import { describe, expect, it } from "vitest";
import { challengeBounds, currentChallengeWeek, formatChallengeWeek, isChallengeWeek } from "@/lib/challengeDates";

describe("New York challenge weeks", () => {
  it("switches the challenge at New York Monday midnight, not UTC midnight", () => {
    expect(currentChallengeWeek(new Date("2026-11-30T04:59:59.999Z"))).toBe("2026-11-23");
    expect(currentChallengeWeek(new Date("2026-11-30T05:00:00.000Z"))).toBe("2026-11-30");
    expect(currentChallengeWeek(new Date("2026-06-08T03:59:59.999Z"))).toBe("2026-06-01");
    expect(currentChallengeWeek(new Date("2026-06-08T04:00:00.000Z"))).toBe("2026-06-08");
  });

  it("uses a 167-hour spring-forward week followed by 72 elapsed hours", () => {
    expect(challengeBounds("2026-03-02")).toEqual({
      starts_at: "2026-03-02T05:00:00.000Z",
      ends_at: "2026-03-09T04:00:00.000Z",
      judging_ends_at: "2026-03-12T04:00:00.000Z",
    });
  });

  it("uses a 169-hour fall-back week followed by 72 elapsed hours", () => {
    expect(challengeBounds("2026-10-26")).toEqual({
      starts_at: "2026-10-26T04:00:00.000Z",
      ends_at: "2026-11-02T05:00:00.000Z",
      judging_ends_at: "2026-11-05T05:00:00.000Z",
    });
  });

  it("validates real Monday dates and keeps the local date in the display label", () => {
    expect(isChallengeWeek("2026-12-07")).toBe(true);
    expect(formatChallengeWeek("2026-12-07")).toBe("Dec 7");
    for (const date of ["2026-12-08", "2026-2-02", "2026-02-30", "2026-13-07"]) {
      expect(isChallengeWeek(date)).toBe(false);
      expect(() => challengeBounds(date)).toThrow(RangeError);
    }
  });
});
