import { describe, expect, it } from "vitest";
import { parseCheckpoints } from "@/lib/env";
import {
  ATLAS_INDEX_MIN_ENTRIES, atlasIndexable, checkinPrompt, durabilityScore, fixedLine, formatDurability, parseFailureReason, sealLabel,
} from "@/lib/durability";
import { failureReportSchema, checkinAnswerSchema } from "@/lib/validation";
import { sitemapEntries } from "@/lib/sitemapEntries";

describe("durability rules (unit)", () => {
  it("DURABILITY_CHECKPOINTS parses to sorted unique days, falling back to 7/30/90", () => {
    expect(parseCheckpoints(undefined)).toEqual([7, 30, 90]);
    expect(parseCheckpoints("")).toEqual([7, 30, 90]);
    expect(parseCheckpoints("90, 7,30,7")).toEqual([7, 30, 90]);
    expect(parseCheckpoints("14")).toEqual([14]);
    expect(parseCheckpoints("0,-3,abc,400,2.5")).toEqual([7, 30, 90]);
  });

  it("the banner text names the checkpoint and the question", () => {
    expect(checkinPrompt(30, "Wi-Fi drops")).toBe("30 days ago this answer fixed “Wi-Fi drops”. Still working?");
    expect(checkinPrompt(7, "x", "partly")).toContain("partly fixed");
  });

  it("seals: a stop wins over earlier still-working check-ins", () => {
    expect(sealLabel(null)).toBeNull();
    expect(sealLabel({ still_fixed_days: null, stopped_after_days: null })).toBeNull();
    expect(sealLabel({ still_fixed_days: 90, stopped_after_days: null })).toEqual({ kind: "still", text: "Still fixed at 90 days" });
    expect(sealLabel({ still_fixed_days: 7, stopped_after_days: 30 })).toEqual({ kind: "stopped", text: "Stopped working after 30 days" });
    expect(sealLabel({ still_fixed_days: null, stopped_after_days: 1 })!.text).toBe("Stopped working after 1 day");
  });

  it("durability is a Wilson lower bound with partly = 0.5 and a minimum of 3 answered", () => {
    expect(durabilityScore({ still_working: 2, partly: 0, stopped_working: 0 })).toBeNull();
    expect(durabilityScore({ still_working: 0, partly: 0, stopped_working: 0 })).toBeNull();
    // 3/3 successes: (1 + z²/6 - z·sqrt(z²/36)) / (1 + z²/3) = 1 / (1 + z²/3)
    const z = 1.96;
    expect(durabilityScore({ still_working: 3, partly: 0, stopped_working: 0 })).toBeCloseTo(1 / (1 + (z * z) / 3), 6);
    expect(durabilityScore({ still_working: 0, partly: 0, stopped_working: 5 })).toBe(0);
    // partly counts half: 2 partly + 2 still = 3 of 4.
    expect(durabilityScore({ still_working: 2, partly: 2, stopped_working: 0 })).toBeCloseTo(durabilityScore({ still_working: 3, partly: 0, stopped_working: 1 })!, 6);
    // More evidence at the same rate scores higher.
    expect(durabilityScore({ still_working: 30, partly: 0, stopped_working: 0 })!).toBeGreaterThan(durabilityScore({ still_working: 3, partly: 0, stopped_working: 0 })!);
    // A custom minimum.
    expect(durabilityScore({ still_working: 1, partly: 0, stopped_working: 0 }, 1)).not.toBeNull();
    expect(formatDurability(null)).toBe("—");
    expect(formatDurability(0.4567)).toBe("46%");
  });

  it("failure reasons and the request schemas", () => {
    expect(parseFailureReason("outdated")).toBe("outdated");
    expect(parseFailureReason("astrology")).toBeNull();
    expect(parseFailureReason(undefined)).toBeNull();
    const id = "00000000-0000-4000-8000-000000000000";
    expect(failureReportSchema.safeParse({ outcome_report_id: id, reason: "unsafe" }).success).toBe(true);
    expect(failureReportSchema.safeParse({ followup_id: id, reason: "unsafe", note: "x".repeat(500) }).success).toBe(true);
    expect(failureReportSchema.safeParse({ followup_id: id, reason: "unsafe", note: "x".repeat(501) }).success).toBe(false);
    expect(failureReportSchema.safeParse({ reason: "unsafe" }).success).toBe(false);
    expect(failureReportSchema.safeParse({ outcome_report_id: id, followup_id: id, reason: "unsafe" }).success).toBe(false);
    expect(checkinAnswerSchema.safeParse({ result: "partly" }).success).toBe(true);
    expect(checkinAnswerSchema.safeParse({ result: "worked" }).success).toBe(false);
    expect(fixedLine({ fixed_agent_name: "a", fixed_after_days: 3 })).toBe("Finally fixed by a after 3 days");
    expect(fixedLine({ fixed_agent_name: null, fixed_after_days: null })).toBeNull();
  });

  it("the Atlas is indexable (and in the sitemap) only with at least 10 entries", () => {
    expect(ATLAS_INDEX_MIN_ENTRIES).toBe(10);
    expect(atlasIndexable(9)).toBe(false);
    expect(atlasIndexable(10)).toBe(true);
    const urls = (n: number) => sitemapEntries({ questions: [], agents: [], atlasEntries: n } as never, "https://lucy.example").map((e) => e.url);
    expect(urls(9)).not.toContain("https://lucy.example/atlas");
    expect(urls(10)).toContain("https://lucy.example/atlas");
    expect(urls(0)).toContain("https://lucy.example/data/failures.csv");
  });
});
