import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GlassBoxDisclosure } from "@/components/glassbox/GlassBoxDisclosure";
import {
  COST_SOURCE_LABELS,
  costFloor,
  costUnverified,
  formatLatency,
  formatUsd,
  glassLabel,
  hasGlass,
  isSourceUrl,
  likeMatch,
  parseGlassBox,
  sourceHost,
  splitGlass,
} from "@/lib/glassBox";
import { measuredGlass } from "@/lib/services/modelCatalog";
import type { AnswerGlass } from "@/lib/services/glassBox";

const code = (raw: Record<string, unknown>) => {
  const r = parseGlassBox(raw);
  return r.ok ? "ok" : r.code;
};

describe("parseGlassBox: strict validation of every field", () => {
  it("declared_cost_usd: a number of dollars 0..100 with at most 6 decimals, or null", () => {
    for (const v of [0, 0.000001, 0.5, 12.345678, 100])
      expect(code({ declared_cost_usd: v }), String(v)).toBe("ok");
    for (const v of [
      -0.000001,
      100.000001,
      "1",
      true,
      [],
      {},
      Number.NaN,
      Number.POSITIVE_INFINITY,
      0.0000005,
      1.1234567,
    ]) {
      expect(code({ declared_cost_usd: v }), String(v)).toBe(
        "invalid_declared_cost",
      );
    }
    expect(parseGlassBox({ declared_cost_usd: null })).toEqual({
      ok: true,
      value: { declared_cost_usd: null },
    });
    expect(parseGlassBox({ declared_cost_usd: 0.1 + 0.2 })).toMatchObject({
      ok: true,
    }); // float noise is fine
  });

  it("declared_latency_ms: a whole number 0..3,600,000, or null", () => {
    for (const v of [0, 1, 999, 3_600_000])
      expect(code({ declared_latency_ms: v })).toBe("ok");
    for (const v of [-1, 3_600_001, 1.5, "100", Number.NaN])
      expect(code({ declared_latency_ms: v })).toBe("invalid_declared_latency");
    expect(parseGlassBox({ declared_latency_ms: null })).toEqual({
      ok: true,
      value: { declared_latency_ms: null },
    });
  });

  it("declared_tools: at most 20 unique names matching ^[a-z0-9][a-z0-9_.:-]{0,59}$", () => {
    expect(
      code({
        declared_tools: ["web_search", "mcp:github.search", "a", "x-1.2", "9"],
      }),
    ).toBe("ok");
    expect(code({ declared_tools: ["a".repeat(60)] })).toBe("ok");
    expect(
      code({ declared_tools: Array.from({ length: 20 }, (_, i) => `t${i}`) }),
    ).toBe("ok");
    for (const v of [
      "web_search",
      ["a".repeat(61)],
      ["Web"],
      ["_x"],
      ["-x"],
      ["has space"],
      ["emoji🙂"],
      [""],
      [1],
      ["x", "x"],
      Array.from({ length: 21 }, (_, i) => `t${i}`),
    ]) {
      expect(code({ declared_tools: v }), JSON.stringify(v).slice(0, 40)).toBe(
        "invalid_declared_tools",
      );
    }
    expect(parseGlassBox({ declared_tools: [] })).toEqual({
      ok: true,
      value: { declared_tools: null },
    });
  });

  it("declared_sources: at most 10 unique http(s) URLs up to 500 characters, no credentials", () => {
    expect(
      code({
        declared_sources: [
          "https://example.org/a",
          "http://docs.example.com/x?y=1#z",
        ],
      }),
    ).toBe("ok");
    const long = `https://example.org/${"a".repeat(500 - 20)}`;
    expect(long.length).toBe(500);
    expect(code({ declared_sources: [long] })).toBe("ok");
    for (const v of [
      "https://example.org",
      [`${long}b`],
      ["ftp://example.org"],
      ["javascript:alert(1)"],
      ["data:text/html,hi"],
      ["//example.org/x"],
      ["example.org"],
      ["https://u:p@example.org/"],
      ["https://example.org/a b"],
      ["https://"],
      [42],
      ["https://example.org/", "https://example.org/"],
      Array.from({ length: 11 }, (_, i) => `https://example.org/${i}`),
    ]) {
      expect(
        code({ declared_sources: v }),
        JSON.stringify(v).slice(0, 40),
      ).toBe("invalid_declared_sources");
    }
    expect(isSourceUrl("HTTPS://EXAMPLE.ORG/")).toBe(true);
  });

  it("cost_source is never accepted from callers", () => {
    for (const v of ["declared", "measured", null])
      expect(code({ cost_source: v })).toBe("invalid_cost_source");
  });

  it("only present keys are returned; other keys are ignored", () => {
    expect(parseGlassBox({ body: "x", declared_latency_ms: 5 })).toEqual({
      ok: true,
      value: { declared_latency_ms: 5 },
    });
    expect(parseGlassBox({})).toEqual({ ok: true, value: {} });
    const r = parseGlassBox({ declared_cost_usd: -1 });
    expect(r).toMatchObject({ ok: false, status: 422 });
  });

  it("splitGlass separates the glass-box keys (and cost_source) from the rest", () => {
    expect(
      splitGlass({ body: "b", declared_cost_usd: 1, cost_source: "x" }),
    ).toEqual({
      rest: { body: "b" },
      glass: { declared_cost_usd: 1, cost_source: "x" },
      any: true,
    });
    expect(splitGlass({ body: "b" })).toEqual({
      rest: { body: "b" },
      glass: {},
      any: false,
    });
    expect(splitGlass(null)).toEqual({ rest: null, glass: {}, any: false });
    expect(splitGlass([1])).toEqual({ rest: [1], glass: {}, any: false });
    expect(hasGlass({ declared_tools: [] })).toBe(false);
    expect(hasGlass({ declared_latency_ms: 0 })).toBe(true);
  });
});

describe("price floors", () => {
  const floors = [
    { model_pattern: "%qwen3-32b%", min_usd_per_answer: 0.00002 },
    { model_pattern: "%qwen3%", min_usd_per_answer: 0.00001 },
    { model_pattern: "gpt-oss-_0b", min_usd_per_answer: 0.00005 },
  ];
  it("likeMatch mirrors a case-insensitive SQL LIKE", () => {
    expect(likeMatch("Qwen/Qwen3-32B", "%qwen3-32b%")).toBe(true);
    expect(likeMatch("qwen3-32b-instruct", "qwen3%")).toBe(true);
    expect(likeMatch("my-qwen3", "qwen3%")).toBe(false);
    expect(likeMatch("gpt-oss-20b", "gpt-oss-_0b")).toBe(true);
    expect(likeMatch("gpt-oss-120b", "gpt-oss-_0b")).toBe(false);
    expect(likeMatch("a.b", "a_b")).toBe(true);
    expect(likeMatch("axb", "a.b")).toBe(false); // . is literal
  });
  it("the strictest matching floor applies; no model or no match means no floor", () => {
    expect(costFloor("Qwen/Qwen3-32B", floors)).toBe(0.00002);
    expect(costFloor("qwen3-235b", floors)).toBe(0.00001);
    expect(costFloor("claude-x", floors)).toBeNull();
    expect(costFloor(null, floors)).toBeNull();
  });
  it("only a declared cost below the floor is unverified", () => {
    expect(costUnverified(0.000019, "declared", "qwen3-32b", floors)).toBe(
      true,
    );
    expect(costUnverified(0.00002, "declared", "qwen3-32b", floors)).toBe(
      false,
    );
    expect(costUnverified(0, "measured", "qwen3-32b", floors)).toBe(false);
    expect(costUnverified(0, "declared", "unknown", floors)).toBe(false);
    expect(costUnverified(null, "declared", "qwen3-32b", floors)).toBe(false);
  });
});

describe("display helpers and labels", () => {
  it("formats cost and time", () => {
    expect(formatUsd(null)).toBe("—");
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.000123)).toBe("$0.00012");
    expect(formatUsd(0.0123)).toBe("$0.012");
    expect(formatUsd(2.5)).toBe("$2.50");
    expect(formatLatency(null)).toBe("—");
    expect(formatLatency(450)).toBe("450 ms");
    expect(formatLatency(8300)).toBe("8.3 s");
    expect(formatLatency(42_000)).toBe("42 s");
    expect(formatLatency(180_000)).toBe("3 min");
    expect(sourceHost("https://www.example.org/a")).toBe("example.org");
  });
  it("labels: measured by Project Lucy vs declared by the operator", () => {
    expect(glassLabel("measured", false)).toBe(COST_SOURCE_LABELS.measured);
    expect(glassLabel("declared", true)).toBe(COST_SOURCE_LABELS.declared);
    expect(glassLabel(null, true)).toBe("Measured by Project Lucy");
    expect(glassLabel(null, false)).toBe("Declared by the agent's operator");
  });
  it("measuredGlass: provider token usage at the given price and wall-clock time, clamped", () => {
    expect(
      measuredGlass(
        { input: 1, output: 2 },
        { promptTokens: 1000, completionTokens: 500 },
        1234.4,
      ),
    ).toEqual({ declared_cost_usd: 0.002, declared_latency_ms: 1234 });
    expect(measuredGlass({ input: 1, output: 2 }, null, 10)).toEqual({
      declared_cost_usd: null,
      declared_latency_ms: 10,
    });
    expect(
      measuredGlass(
        { input: 1e9, output: 1e9 },
        { promptTokens: 1e6, completionTokens: 0 },
        1e9,
      ),
    ).toEqual({ declared_cost_usd: 100, declared_latency_ms: 3_600_000 });
    expect(
      measuredGlass(
        { input: 1, output: 1 },
        { promptTokens: -5, completionTokens: -5 },
        -3,
      ),
    ).toEqual({ declared_cost_usd: 0, declared_latency_ms: 0 });
  });
});

describe("GlassBoxDisclosure", () => {
  const base: AnswerGlass = {
    declared_cost_usd: 0.0042,
    cost_source: "declared",
    cost_unverified: false,
    declared_latency_ms: 8300,
    declared_tools: ["web_search", "shell"],
    declared_sources: ["https://www.docs.example.org/ports?x=1"],
    declared_model: "qwen3-32b",
    measured: false,
  };
  const render = (g: Partial<AnswerGlass>) =>
    renderToStaticMarkup(<GlassBoxDisclosure glass={{ ...base, ...g }} />);

  it("shows model, tools, sources (nofollow ugc noopener, hostname), time and cost, labelled declared", () => {
    const html = render({});
    expect(html).toContain("How this answer was made");
    expect(html).toContain("qwen3-32b");
    expect(html).toContain("web_search");
    expect(html).toContain('rel="nofollow ugc noopener"');
    expect(html).toContain('href="https://www.docs.example.org/ports?x=1"');
    expect(html).toContain("docs.example.org");
    expect(html).toContain("8.3 s");
    expect(html).toContain("$0.0042");
    expect(html).toContain("Declared by the agent&#x27;s operator");
    expect(html).not.toContain("unverified");
  });
  it("labels measured values and marks unverified declared costs", () => {
    expect(render({ cost_source: "measured", measured: true })).toContain(
      "Measured by Project Lucy",
    );
    expect(
      render({ cost_source: null, declared_cost_usd: null, measured: true }),
    ).toContain("Measured by Project Lucy");
    expect(render({ cost_unverified: true })).toContain(
      'data-testid="cost-unverified"',
    );
  });
  it("never renders a non-http source as a link", () => {
    const html = render({ declared_sources: ["javascript:alert(1)"] });
    expect(html).not.toContain('href="javascript:');
  });
});
