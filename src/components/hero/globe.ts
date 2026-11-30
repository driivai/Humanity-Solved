// Orthographic globe renderer for the landing hero. Pure functions (no DOM), so they're unit
// tested in tests/ui/globe.test.ts.
//
// Setup (once per size): for every canvas pixel that lands on the sphere, precompute
//   - the texture column for longitude 0 of the rotation (`lon`, fractional texels),
//   - the texture row offset for its latitude (`row`),
//   - a static light factor (sun from upper-left, soft terminator, darker limb) (`shade`).
// Per frame: u = lon[i] - offset (wrap), one texel fetch, one multiply per channel.
// No trigonometry runs per frame.

export interface GlobeView {
  /** Canvas backing size in device pixels. */
  width: number;
  height: number;
  /** Sphere radius and centre in the same device-pixel space (the centre may be off-canvas). */
  radius: number;
  cx: number;
  cy: number;
  /** Tilt in degrees: positive tips the north limb toward the viewer (40 puts ~50°N on the top limb). */
  tiltDeg: number;
  /** Longitude (degrees) at the centre column when offset = 0. */
  centerLonDeg: number;
  texWidth: number;
  texHeight: number;
}

export interface GlobeLookup {
  /** Index into the output pixel buffer for each sphere pixel. */
  pixel: Int32Array;
  /** Texture column at offset 0, in [0, texWidth). */
  lon: Float32Array;
  /** Texture row * texWidth. */
  row: Uint32Array;
  /** Light factor, 0..256 (fixed point). */
  shade: Uint16Array;
  texWidth: number;
}

// Sun direction in screen space (x right, y up, z toward the viewer): upper-left, in front.
const SUN = (() => {
  const v = [-0.62, 0.5, 0.6];
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return v.map((c) => c / n) as [number, number, number];
})();

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface LookupBuilder {
  lut: GlobeLookup;
  /** Fills up to `rows` more canvas rows; returns true when the table is complete. */
  step(rows: number): boolean;
}

/**
 * Incremental lookup-table builder, so the work can be spread over idle slices instead of one
 * long task. Trig runs here only (never per frame).
 */
export function createLookupBuilder(v: GlobeView): LookupBuilder {
  const tilt = (v.tiltDeg * Math.PI) / 180;
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);
  const lon0 = (v.centerLonDeg * Math.PI) / 180;
  const r2 = v.radius * v.radius;
  const span = (py: number): [number, number] | null => {
    const dy = v.cy - (py + 0.5);
    const rem = r2 - dy * dy;
    if (rem <= 0) return null;
    const half = Math.sqrt(rem);
    const x0 = Math.max(0, Math.ceil(v.cx - half - 0.5));
    const x1 = Math.min(v.width - 1, Math.floor(v.cx + half - 0.5));
    return x1 >= x0 ? [x0, x1] : null;
  };

  // Count sphere pixels first (cheap: one sqrt per row) so the arrays are allocated once.
  let n = 0;
  for (let py = 0; py < v.height; py++) {
    const sp = span(py);
    if (sp) n += sp[1] - sp[0] + 1;
  }
  const lut: GlobeLookup = {
    pixel: new Int32Array(n),
    lon: new Float32Array(n),
    row: new Uint32Array(n),
    shade: new Uint16Array(n),
    texWidth: v.texWidth,
  };
  let i = 0;
  let py = 0;

  const step = (rows: number): boolean => {
    const end = Math.min(v.height, py + rows);
    for (; py < end; py++) {
      const sp = span(py);
      if (!sp) continue;
      const sy = (v.cy - (py + 0.5)) / v.radius; // screen y, up
      for (let px = sp[0]; px <= sp[1]; px++) {
        const sx = (px + 0.5 - v.cx) / v.radius;
        const sz = Math.sqrt(Math.max(0, 1 - sx * sx - sy * sy));
        // Rotate screen -> world about the x axis by the tilt.
        const wy = sy * cosT - sz * sinT;
        const wz = sy * sinT + sz * cosT;
        const lat = Math.asin(Math.max(-1, Math.min(1, wy)));
        let lng = Math.atan2(sx, wz) + lon0; // east is +x on screen
        lng = ((((lng + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
        const u = ((lng + Math.PI) / (2 * Math.PI)) * v.texWidth;
        const tv = Math.min(v.texHeight - 1, Math.max(0, Math.floor(((Math.PI / 2 - lat) / Math.PI) * v.texHeight)));

        // Lighting (static: the sun is fixed relative to the camera).
        const d = sx * SUN[0] + sy * SUN[1] + sz * SUN[2];
        const day = smoothstep(-0.18, 0.42, d); // soft terminator
        const limb = 0.5 + 0.5 * Math.sqrt(sz); // darker toward the edge
        const light = (0.1 + 0.98 * day) * limb;

        lut.pixel[i] = py * v.width + px;
        lut.lon[i] = u >= v.texWidth ? u - v.texWidth : u;
        lut.row[i] = tv * v.texWidth;
        lut.shade[i] = Math.min(256, Math.round(light * 256));
        i++;
      }
    }
    return py >= v.height;
  };
  return { lut, step };
}

/** Builds the whole lookup table synchronously. */
export function buildLookup(v: GlobeView): GlobeLookup {
  const b = createLookupBuilder(v);
  b.step(v.height);
  return b.lut;
}

/**
 * Draws one frame. `texture` and `out` are RGBA pixels viewed as Uint32 (little-endian ABGR).
 * `offset` is the rotation in texels, in [0, texWidth). Only sphere pixels are written; the
 * caller clears `out` once (transparent) when it's created.
 */
export function renderFrame(lut: GlobeLookup, texture: Uint32Array, out: Uint32Array, offset: number): void {
  const { pixel, lon, row, shade, texWidth } = lut;
  const n = pixel.length;
  for (let i = 0; i < n; i++) {
    let u = lon[i]! - offset;
    if (u < 0) u += texWidth;
    const c = texture[row[i]! + (u | 0)]!;
    const s = shade[i]!;
    out[pixel[i]!] =
      0xff000000 | // opaque
      ((((c >>> 16) & 0xff) * s) >> 8) << 16 |
      ((((c >>> 8) & 0xff) * s) >> 8) << 8 |
      (((c & 0xff) * s) >> 8);
  }
}

/** Rotation offset (texels) after `ms` milliseconds for one full turn every `periodMs`. */
export function offsetAt(ms: number, periodMs: number, texWidth: number): number {
  const turns = (ms % periodMs) / periodMs;
  return turns * texWidth;
}

/** Device-pixel scale for a canvas of cssW x cssH, at most `dpr`, keeping the backing under maxPixels. */
export function backingScale(cssW: number, cssH: number, dpr: number, maxPixels: number): number {
  if (cssW <= 0 || cssH <= 0) return 1;
  return Math.max(0.5, Math.min(dpr, Math.sqrt(maxPixels / (cssW * cssH))));
}
