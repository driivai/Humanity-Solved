#!/usr/bin/env node
// Regenerates every raster brand icon from the two source SVGs:
//
//   src/app/icon.svg            the favicon drawing (heavier strokes, reads at 16px)
//   public/brand/logo-mark.svg  the logo mark (also inlined in src/components/brand/Logo.tsx)
//
// Run `npm run brand:icons` after changing either file and commit the outputs.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const at = (p) => path.join(root, p);
const BRAND_BLUE = "#2563EB";

const iconSvg = await readFile(at("src/app/icon.svg"), "utf8");
const markSvg = await readFile(at("public/brand/logo-mark.svg"), "utf8");

/** The SVG rendered to a square PNG of `size` pixels. */
const png = (svg, size) => sharp(Buffer.from(svg), { density: 72 * Math.max(1, Math.ceil(size / 112)) }).resize(size, size).png().toBuffer();

/** The drawing without its rounded background tile, so it can sit on a full-bleed square. */
function glyphOnly(svg) {
  const out = svg.replace(/<rect width="112" height="112" rx="\d+" fill="#2563EB"\/>/, "");
  if (out === svg) throw new Error("Could not find the background tile in the SVG");
  return out;
}

/** A full-bleed brand-blue square with the glyph scaled to `scale` of the canvas, centred. */
async function fullBleed(svg, size, scale) {
  const inner = Math.round(size * scale);
  const offset = Math.round((size - inner) / 2);
  return sharp({ create: { width: size, height: size, channels: 4, background: BRAND_BLUE } })
    .composite([{ input: await png(glyphOnly(svg), inner), left: offset, top: offset }])
    .flatten({ background: BRAND_BLUE })
    .png()
    .toBuffer();
}

/** An .ico holding PNG-encoded images (supported by every current browser and by Windows). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size === 256 ? 0 : size, 0);
    e.writeUInt8(size === 256 ? 0 : size, 1);
    e.writeUInt8(0, 2); // no palette
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

const outputs = {
  "src/app/favicon.ico": ico(await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(iconSvg, size) })))),
  "src/app/apple-icon.png": await fullBleed(iconSvg, 180, 0.76),
  "public/icons/icon-192.png": await png(markSvg, 192),
  "public/icons/icon-512.png": await png(markSvg, 512),
  "public/icons/icon-maskable-512.png": await fullBleed(markSvg, 512, 0.6),
};

for (const [file, data] of Object.entries(outputs)) {
  await writeFile(at(file), data);
  console.log(`${file}  ${data.length} bytes`);
}
