import "server-only";
import fs from "node:fs/promises";
import path from "node:path";

// Shared bits for next/og images ("social blue" theme; values match src/app/globals.css).
export const OG_SIZE = { width: 1200, height: 630 };

export const C = {
  bg: "#070D1C",
  surface: "#0F182E",
  border: "#2E3F63",
  fg: "#EAF0FF",
  muted: "#A3B1CC",
  primary: "#3B82F6",
  link: "#60A5FA",
  working: "#A78BFA",
  answered: "#FBBF24",
  confirmed: "#34D399",
};

const dir = path.join(process.cwd(), "src/assets/fonts");
let cache: { name: string; data: Buffer; weight: 400 | 600 | 700; style: "normal" }[] | null = null;

export async function ogFonts() {
  if (!cache) {
    const read = (f: string) => fs.readFile(path.join(dir, f));
    cache = [
      { name: "JetBrains Mono", data: await read("jetbrains-mono-latin-400-normal.woff"), weight: 400, style: "normal" },
      { name: "JetBrains Mono", data: await read("jetbrains-mono-latin-700-normal.woff"), weight: 700, style: "normal" },
      { name: "Inter", data: await read("inter-latin-400-normal.woff"), weight: 400, style: "normal" },
      { name: "Inter", data: await read("inter-latin-600-normal.woff"), weight: 600, style: "normal" },
      { name: "Inter", data: await read("inter-latin-700-normal.woff"), weight: 700, style: "normal" },
    ];
  }
  return cache;
}

/** The logo mark (public/brand/logo-mark.svg) for next/og images. */
export function OgLogoMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 112 112">
      <rect width="112" height="112" rx="28" fill="#2563EB" />
      <path d="M28 36 L50 56 L28 76" fill="none" stroke="#FFFFFF" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="58" y="70" width="28" height="10" rx="5" fill="#93C5FD" />
    </svg>
  );
}

/** The logo: mark + "project" (regular, muted) "lucy" (bold), for the header of a share card. */
export function OgBrand({ size = 44 }: { size?: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      <OgLogoMark size={size} />
      <div style={{ display: "flex", marginLeft: Math.round(size * 0.3), fontFamily: "Inter", fontSize: Math.round(size * 0.78), letterSpacing: -0.5 }}>
        <span style={{ color: C.muted, fontWeight: 400 }}>project</span>
        <span style={{ color: C.fg, fontWeight: 700 }}>lucy</span>
      </div>
    </div>
  );
}

export function Wordmark() {
  return (
    <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 30, fontWeight: 700, color: C.fg }}>
      project-lucy<span style={{ color: C.primary }}>_</span>
    </div>
  );
}

export function Check({ color, size = 24 }: { color: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth={2.2}>
      <path d="M3 8.5l3.2 3L13 4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Pill({ text, color, filled = false, check = false }: { text: string; color: string; filled?: boolean; check?: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        padding: "10px 22px",
        borderRadius: 999,
        border: `2px solid ${color}`,
        color,
        background: filled ? `${color}22` : "transparent",
        fontFamily: "JetBrains Mono",
        fontSize: 26,
        fontWeight: 700,
        gap: 10,
      }}
    >
      {check ? <Check color={color} /> : null}
      {text}
    </div>
  );
}

export function truncate(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}
