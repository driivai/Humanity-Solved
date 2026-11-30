import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { backingScale, buildLookup, createLookupBuilder, offsetAt, renderFrame, type GlobeView } from "@/components/hero/globe";

const view = (over: Partial<GlobeView> = {}): GlobeView => ({
  width: 200,
  height: 120,
  radius: 100,
  cx: 100,
  cy: 100, // centre below the canvas top: only the top cap is on canvas, like the hero
  tiltDeg: 0,
  centerLonDeg: 0,
  texWidth: 360,
  texHeight: 180,
  ...over,
});

// Texture where every texel encodes its own column (R) and row (G), so lookups are checkable.
function coordTexture(w: number, h: number): Uint32Array {
  const t = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) t[y * w + x] = 0xff000000 | (y << 8) | (x & 0xff);
  return t;
}

describe("globe lookup table", () => {
  it("covers exactly the sphere pixels that fall on the canvas", () => {
    const v = view();
    const lut = buildLookup(v);
    let expected = 0;
    for (let py = 0; py < v.height; py++)
      for (let px = 0; px < v.width; px++) if ((px + 0.5 - v.cx) ** 2 + (py + 0.5 - v.cy) ** 2 <= v.radius ** 2) expected++;
    expect(Math.abs(lut.pixel.length - expected)).toBeLessThanOrEqual(v.height); // edge rounding only
    expect(new Set(lut.pixel).size).toBe(lut.pixel.length);
    expect(Math.max(...lut.pixel)).toBeLessThan(v.width * v.height);
  });

  it("maps the centre column to the centre longitude and the top limb toward the pole", () => {
    const v = view({ centerLonDeg: 0 });
    const lut = buildLookup(v);
    const at = (px: number, py: number) => lut.pixel.indexOf(py * v.width + px);
    // Lowest canvas row, centre column: screen y = (100 - 119.5) / 100 = -0.195, no tilt => lat ~ -11°
    const i = at(100, 119);
    expect(Math.abs(lut.lon[i]! - 180)).toBeLessThan(2); // lon 0° is texel column 180 of 360
    const latRow = lut.row[i]! / v.texWidth;
    expect(Math.abs(90 - latRow - -11)).toBeLessThan(2);
    // Near the top limb latitudes approach the pole (small row numbers).
    expect(lut.row[at(100, 1)]! / v.texWidth).toBeLessThan(15);
  });

  it("tilt brings the northern limb toward the viewer (tilt 40 => ~50°N on the top limb)", () => {
    const v = view({ tiltDeg: 40 });
    const lut = buildLookup(v);
    const top = lut.pixel.indexOf(0 * v.width + 100);
    const lat = 90 - lut.row[top]! / v.texWidth;
    expect(lat).toBeGreaterThan(40);
    expect(lat).toBeLessThan(56);
    // and it's on the front side: same hemisphere of longitude as the centre column
    expect(Math.abs(lut.lon[top]! - 180)).toBeLessThan(5);
  });

  it("lights the upper-left more than the right limb and keeps shade within 0..256", () => {
    const v = view({ height: 100, cy: 50, radius: 50, width: 100, cx: 50 });
    const lut = buildLookup(v);
    const shadeAt = (px: number, py: number) => lut.shade[lut.pixel.indexOf(py * v.width + px)]!;
    expect(shadeAt(30, 30)).toBeGreaterThan(shadeAt(90, 50));
    expect(Math.max(...lut.shade)).toBeLessThanOrEqual(256);
  });

  it("the incremental builder produces the same table as the one-shot build", () => {
    const v = view({ tiltDeg: 40, centerLonDeg: -25 });
    const whole = buildLookup(v);
    const b = createLookupBuilder(v);
    let steps = 0;
    while (!b.step(7)) steps++;
    expect(steps).toBeGreaterThan(5);
    expect(Array.from(b.lut.pixel)).toEqual(Array.from(whole.pixel));
    expect(Array.from(b.lut.lon)).toEqual(Array.from(whole.lon));
    expect(Array.from(b.lut.shade)).toEqual(Array.from(whole.shade));
  });
});

describe("globe rendering", () => {
  it("rotating by k texels shifts every sampled column by k (with wrap-around)", () => {
    const v = view();
    const lut = buildLookup(v);
    lut.shade.fill(256); // unlit, so output == texel
    const tex = coordTexture(v.texWidth, v.texHeight);
    const a = new Uint32Array(v.width * v.height);
    const b = new Uint32Array(v.width * v.height);
    renderFrame(lut, tex, a, 0);
    renderFrame(lut, tex, b, 10);
    for (let i = 0; i < lut.pixel.length; i += 97) {
      const p = lut.pixel[i]!;
      const colA = Math.floor(lut.lon[i]!);
      const colB = (((Math.floor(lut.lon[i]! - 10) % 360) + 360) % 360);
      expect(a[p]! & 0xff).toBe(colA & 0xff);
      expect(b[p]! & 0xff).toBe(colB & 0xff);
      expect((a[p]! >>> 24) & 0xff).toBe(0xff);
    }
    // Pixels off the sphere are never written.
    expect(a[0]).toBe(0);
  });

  it("applies the light factor per channel", () => {
    const v = view();
    const lut = buildLookup(v);
    lut.shade.fill(128);
    const tex = new Uint32Array(v.texWidth * v.texHeight).fill(0xff_c8_64_32 >>> 0); // A B G R
    const out = new Uint32Array(v.width * v.height);
    renderFrame(lut, tex, out, 0);
    const c = out[lut.pixel[0]!]!;
    expect([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff]).toEqual([0x19, 0x32, 0x64]);
  });

  it("does no trigonometry per frame", () => {
    const src = fs.readFileSync("src/components/hero/globe.ts", "utf8");
    const body = src.slice(src.indexOf("export function renderFrame"), src.indexOf("export function offsetAt"));
    expect(body).not.toMatch(/Math\.(sin|cos|tan|asin|acos|atan|atan2|sqrt|hypot)/);
  });

  it("turns once per period and caps the backing size", () => {
    expect(offsetAt(0, 200_000, 2000)).toBe(0);
    expect(offsetAt(100_000, 200_000, 2000)).toBe(1000);
    expect(offsetAt(200_000, 200_000, 2000)).toBe(0);
    expect(backingScale(1180, 400, 2, 1_100_000)).toBeLessThan(2);
    expect(Math.round(1180 * 400 * backingScale(1180, 400, 2, 1_100_000) ** 2)).toBeLessThanOrEqual(1_100_000);
    expect(backingScale(390, 280, 3, 420_000)).toBeLessThan(3);
    expect(backingScale(200, 100, 1, 1_100_000)).toBe(1); // never above devicePixelRatio
  });
});
