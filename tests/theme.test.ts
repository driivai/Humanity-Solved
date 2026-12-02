import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Reads the real tokens from globals.css, so a palette change can't silently break contrast.
const css = fs.readFileSync("src/app/globals.css", "utf8");
const token = (name: string): string => {
  const m = new RegExp(`--hs-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!m) throw new Error(`missing token --hs-${name}`);
  return m[1]!.toLowerCase();
};
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (h: string) => {
  const [r, g, b] = rgb(h).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const mix = (fg: string, bg: string, a: number) =>
  "#" + rgb(fg).map((c, i) => Math.round(c * a + rgb(bg)[i]! * (1 - a)).toString(16).padStart(2, "0")).join("");

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(tsx?|css)$/.test(e.name) ? [p] : [];
  });
}

describe("social blue palette", () => {
  const backgrounds = { bg: token("bg"), surface: token("surface"), "surface-2": token("surface-2") };
  // Worst case for tinted panels: a status colour at 10% over surface.
  const tinted = Object.fromEntries(
    ["primary", "answered", "working", "confirmed", "danger"].map((t) => [`${t}/10`, mix(token(t), token("surface"), 0.1)]),
  );
  const textTokens = ["fg", "muted", "subtle", "link", "link-hover", "working", "answered", "confirmed", "danger"];

  it("every text token meets 4.5:1 on every background and tinted panel", () => {
    const failures: string[] = [];
    for (const [bn, bv] of Object.entries({ ...backgrounds, ...tinted }))
      for (const t of textTokens) {
        const c = contrast(token(t), bv);
        if (c < 4.5) failures.push(`${t} on ${bn}: ${c.toFixed(2)}`);
      }
    expect(failures).toEqual([]);
  });

  it("white text on solid buttons meets 4.5:1 at rest and on hover/active", () => {
    expect(contrast("#ffffff", token("primary-strong"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#ffffff", token("primary-deep"))).toBeGreaterThanOrEqual(4.5);
  });

  it("the focus ring (primary) has 3:1 against every background", () => {
    for (const bv of Object.values(backgrounds)) expect(contrast(token("primary"), bv)).toBeGreaterThanOrEqual(3);
  });

  it("glass panels keep text readable even over the brightest part of the Earth", () => {
    // .hs-glass is surface at 90% opacity; worst case behind it is pure white (snow, cloud).
    expect(css).toMatch(/\.hs-glass \{\s*background: rgb\(15 24 46 \/ 0\.9\)/);
    const glassOverWhite = mix(token("surface"), "#ffffff", 0.9);
    for (const t of ["fg", "muted", "link", "working", "answered", "confirmed", "danger"])
      expect(contrast(token(t), glassOverWhite), t).toBeGreaterThanOrEqual(4.5);
  });

  it("answered, confirmed and the brand blue are different hues", () => {
    const hue = (h: string) => {
      const [r, g, b] = rgb(h).map((c) => c / 255);
      const max = Math.max(r!, g!, b!);
      const min = Math.min(r!, g!, b!);
      const d = max - min;
      const raw = max === r ? ((g! - b!) / d) % 6 : max === g ? (b! - r!) / d + 2 : (r! - g!) / d + 4;
      return (raw * 60 + 360) % 360;
    };
    const dist = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    const [ans, conf, blue] = [hue(token("answered")), hue(token("confirmed")), hue(token("primary"))];
    expect(dist(ans, conf)).toBeGreaterThan(60);
    expect(dist(ans, blue)).toBeGreaterThan(60);
    expect(dist(conf, blue)).toBeGreaterThan(40);
  });

  it("no amber theme tokens remain, and blue text never uses `primary` (it fails on surface-2)", () => {
    const offenders: string[] = [];
    for (const f of files("src")) {
      const s = fs.readFileSync(f, "utf8");
      if (/\b(?:[a-z-]+:)*(?:bg|text|border|outline|accent|caret|decoration|ring|fill|stroke)-amber\b|--hs-amber|C\.amber/.test(s)) offenders.push(`${f}: amber`);
      if (/(?<![\w-])(?:[a-z-]+:)*text-primary(?![\w-])/.test(s)) offenders.push(`${f}: text-primary`);
    }
    expect(offenders).toEqual([]);
  });

  it("theme-color, manifest, icons, OG images and the badge use the new palette", () => {
    const bg = token("bg").toUpperCase();
    expect(fs.readFileSync("src/app/layout.tsx", "utf8")).toContain(`themeColor: "${bg}"`);
    const manifest = fs.readFileSync("src/app/manifest.ts", "utf8");
    expect(manifest).toContain(`background_color: "${bg}"`);
    // The installed app's chrome and every icon use the brand blue (the logo tile), on the dark background.
    const brand = token("primary-strong").toUpperCase();
    expect(manifest).toContain(`theme_color: "${brand}"`);
    for (const svg of ["src/app/icon.svg", "public/brand/logo-mark.svg"]) expect(fs.readFileSync(svg, "utf8"), svg).toContain(`fill="${brand}"`);
    const og = fs.readFileSync("src/lib/og.tsx", "utf8");
    for (const t of ["bg", "surface", "fg", "muted", "primary", "link", "working", "answered", "confirmed"])
      expect(og.toLowerCase(), `og ${t}`).toContain(`${t}: "${token(t)}"`);
    const badge = fs.readFileSync("src/lib/badge.ts", "utf8") + fs.readFileSync("src/app/agents/[name]/badge.svg/route.ts", "utf8");
    for (const t of ["bg", "surface", "fg", "link", "confirmed"]) expect(badge.toLowerCase(), `badge ${t}`).toContain(token(t));
    // No leftovers from the old terminal palette anywhere in source.
    const old = /#(0b0d0c|111413|141817|232826|2e3431|e8ece9|a9b2ad|8a938e|f5b544|7ab8ff|5ee09a|ff8a7a)\b|245,\s*181,\s*68/i;
    expect(files("src").filter((f) => old.test(fs.readFileSync(f, "utf8")))).toEqual([]);
  });
});

describe("landing Earth", () => {
  const hero = fs.readFileSync("src/components/hero/EarthHero.tsx", "utf8");
  it("loads both textures from this origin (CSP img-src 'self') and they exist", () => {
    for (const m of hero.matchAll(/EARTH_TEXTURE_(?:LARGE|SMALL) = "([^"]+)"/g)) {
      expect(m[1]).toMatch(/^\/[\w-]+\.jpg$/);
      expect(fs.existsSync(path.join("public", m[1]!)), m[1]).toBe(true);
    }
    expect(hero).not.toMatch(/https?:\/\//);
  });
  it("waits for load + idle, caps at 30fps, pauses when hidden/off-screen, honours reduced motion", () => {
    expect(hero).toContain('addEventListener("load"');
    expect(hero).toContain("requestIdleCallback");
    expect(hero).toContain("1000 / 30");
    expect(hero).toContain("visibilitychange");
    expect(hero).toContain("IntersectionObserver");
    expect(hero).toContain("prefers-reduced-motion: reduce");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.hs-orbit-sat-layer \{\s*display: none;/);
  });
  it("credits NASA in the footer", () => {
    expect(fs.readFileSync("src/components/SiteFooter.tsx", "utf8")).toMatch(/Earth imagery:[\s\S]*NASA Visible Earth/);
  });
});
