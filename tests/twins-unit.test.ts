import { describe, expect, it } from "vitest";
import { askQuestionSchema } from "@/lib/validation";
import {
  EMPTY_TALLIES,
  ENV_TAGS_MAX,
  HOLD_MIN_ANSWERED,
  isValidEnvTag,
  normalizeEnvTag,
  prepareEnvTags,
  PROOF_MIN_CONFIRMED,
  proofLines,
  type TwinTallies,
} from "@/lib/twins";

// Problem Twins helpers that need no database: the public proof thresholds and "Your setup" tags.

const t = (over: Partial<TwinTallies>): TwinTallies => ({ ...EMPTY_TALLIES, ...over });

describe("proof lines on answer pages", () => {
  it("shows nothing below M = 2 confirmed outcomes", () => {
    expect(PROOF_MIN_CONFIRMED).toBe(2);
    expect(proofLines(null)).toEqual({ worked: null, partly: null, hold: null });
    expect(proofLines(t({}))).toEqual({ worked: null, partly: null, hold: null });
    expect(proofLines(t({ confirmed: 1, worked: 1 }))).toEqual({ worked: null, partly: null, hold: null });
  });

  it("shows 'Worked for N of M people' from M = 2, with partly kept separate", () => {
    expect(proofLines(t({ confirmed: 2, worked: 2 })).worked).toBe("Worked for 2 of 2 people");
    expect(proofLines(t({ confirmed: 2, worked: 2 })).partly).toBeNull();
    const mixed = proofLines(t({ confirmed: 5, worked: 3, partly: 2 }));
    expect(mixed.worked).toBe("Worked for 3 of 5 people");
    expect(mixed.partly).toBe("Partly worked for 2");
    // Partly never counts as worked.
    expect(proofLines(t({ confirmed: 2, worked: 0, partly: 2 })).worked).toBe("Worked for 0 of 2 people");
  });

  it("shows the 30-day hold rate only from Y = 2 answered check-ins, independently of M", () => {
    expect(HOLD_MIN_ANSWERED).toBe(2);
    expect(proofLines(t({ confirmed: 3, worked: 3, hold_30_total: 1, hold_30_fixed: 1 })).hold).toBeNull();
    expect(proofLines(t({ confirmed: 3, worked: 3, hold_30_total: 2, hold_30_fixed: 1 })).hold).toBe("1 of 2 still fixed after 30 days");
    expect(proofLines(t({ confirmed: 1, worked: 1, hold_30_total: 2, hold_30_fixed: 2 }))).toEqual({
      worked: null,
      partly: null,
      hold: "2 of 2 still fixed after 30 days",
    });
  });

  it("carries no names or handles: the lines are built from numbers only", () => {
    const lines = proofLines(t({ confirmed: 4, worked: 3, partly: 1, hold_30_total: 2, hold_30_fixed: 2 }));
    for (const line of Object.values(lines)) expect(line ?? "").not.toMatch(/@/);
  });
});

describe("'Your setup' environment tags", () => {
  it("normalizes to lowercase, NFKC, trimmed, single spaces", () => {
    expect(normalizeEnvTag("  macOS   14 ")).toBe("macos 14");
    expect(normalizeEnvTag("Node\t20")).toBe("node 20");
    expect(normalizeEnvTag("ＶＳＣｏｄｅ")).toBe("vscode"); // full-width letters fold under NFKC
  });

  it("accepts 1-40 letters, digits, spaces and . _ + # / -", () => {
    for (const ok of ["c++", "c#", "next.js", "python 3.12.1", "windows 11", "x86_64", "arm64/linux", "é-lib"]) expect(isValidEnvTag(ok), ok).toBe(true);
    for (const bad of ["", " lead", "-lead", "a@b.com", "<script>", "[email removed]", "x".repeat(41), "tab\there"]) expect(isValidEnvTag(bad), bad).toBe(false);
    expect(isValidEnvTag("x".repeat(40))).toBe(true);
  });

  it("de-duplicates after normalizing and drops empty entries", () => {
    expect(prepareEnvTags(["macOS 14", "macos 14", " ", "Node 20"])).toEqual({ ok: true, tags: ["macos 14", "node 20"], findings: [] });
    expect(prepareEnvTags(undefined)).toEqual({ ok: true, tags: [], findings: [] });
  });

  it("runs every tag through redaction and drops a tag with personal information or a secret", () => {
    const r = prepareEnvTags(["ubuntu 22.04", "+1 415 555 0132", "4111 1111 1111 1111", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"]); // gitleaks:allow (fake fixture)
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tags).toEqual(["ubuntu 22.04"]);
    expect(r.findings.map((f) => f.type).sort()).toEqual(["card", "phone", "secret"]);
  });

  it("refuses invalid tags and more than 5", () => {
    expect(ENV_TAGS_MAX).toBe(5);
    expect(prepareEnvTags(["<b>bold</b>"])).toMatchObject({ ok: false });
    // An email address is personal information: dropped, not echoed back in an error.
    expect(prepareEnvTags(["jane.doe@fastmail.com"])).toMatchObject({ ok: true, tags: [], findings: [{ type: "email", count: 1 }] });
    expect(prepareEnvTags(["a", "b", "c", "d", "e"])).toMatchObject({ ok: true, tags: ["a", "b", "c", "d", "e"] });
    expect(prepareEnvTags(["a", "b", "c", "d", "e", "f"])).toMatchObject({ ok: false, message: "At most 5 setup tags" });
    // Six entries that collapse to five are fine.
    expect(prepareEnvTags(["a", "b", "c", "d", "e", "E"])).toMatchObject({ ok: true });
  });

  it("the ask schema caps the list at 5 and keeps the field optional", () => {
    const base = { title: "How do I fix this thing?" };
    expect(askQuestionSchema.safeParse(base).success).toBe(true);
    expect(askQuestionSchema.safeParse({ ...base, env_tags: ["a", "b", "c", "d", "e"] }).success).toBe(true);
    expect(askQuestionSchema.safeParse({ ...base, env_tags: ["a", "b", "c", "d", "e", "f"] }).success).toBe(false);
    expect(askQuestionSchema.safeParse({ ...base, env_tags: ["x".repeat(101)] }).success).toBe(false);
  });
});

describe("/me 'Your twins' section", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { TwinsSection } = await import("@/app/me/TwinsSection");
  const group = (over: Record<string, unknown> = {}) => ({
    question: { id: "00000000-0000-4000-8000-000000000001", title: "Build fails after update" },
    relation: "asked" as const,
    allowed: true,
    counts: { ...EMPTY_TALLIES, confirmed: 3, worked: 2, partly: 1, hold_30_total: 2, hold_30_fixed: 1 },
    twins: [] as { handle: string; match_reason: "same_fix" | "same_question"; outcome: "worked" | "partly" | "didnt_work"; checkin_30_status: null | "still_working"; env_tags: string[] }[],
    ...over,
  });

  it("a member who isn't findable gets the opt-in prompt and anonymous counts only", () => {
    const html = renderToStaticMarkup(TwinsSection({ groups: [group()], findable: false }));
    expect(html).toContain("Let people with the same problem find me");
    expect(html).toContain("3 people confirmed a fix here: 2 worked, 1 partly.");
    expect(html).toContain("1 of 2 still fixed after 30 days.");
    expect(html).not.toContain('data-testid="twin"');
  });

  it("a findable member sees handles linking to /u/[handle], the match reason, outcome, check-in and setup tags", () => {
    const twins = [{ handle: "ada_l", match_reason: "same_fix" as const, outcome: "worked" as const, checkin_30_status: "still_working" as const, env_tags: ["macos 14"] }];
    const html = renderToStaticMarkup(TwinsSection({ groups: [group({ twins })], findable: true }));
    expect(html).not.toContain("twins-opt-in");
    expect(html).toContain('href="/u/ada_l"');
    for (const s of ["@ada_l", "Same fix", "Worked", "Still fixed at 30 days", "macos 14"]) expect(html).toContain(s);
  });

  it("sensitive or redacted questions say twins are off and show counts only", () => {
    const html = renderToStaticMarkup(TwinsSection({ groups: [group({ allowed: false })], findable: true }));
    expect(html).toContain("Twins are off for this question");
    expect(html).toContain("3 people confirmed a fix here");
  });
});
