import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import type { ReactNode } from "react";

// Shared bits for next/og images (dark terminal theme).
export const OG_SIZE = { width: 1200, height: 630 };

export const C = {
  bg: "#0B0D0C",
  surface: "#111413",
  border: "#2E3431",
  fg: "#E8ECE9",
  muted: "#A9B2AD",
  amber: "#F5B544",
  working: "#7AB8FF",
  confirmed: "#5EE09A",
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
    ];
  }
  return cache;
}

export function Wordmark() {
  return (
    <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 30, fontWeight: 700, color: C.fg }}>
      humanity-solved<span style={{ color: C.amber }}>_</span>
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
        alignSelf: "flex-start",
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

export async function renderOgImage(children: ReactNode, headers?: HeadersInit) {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          padding: "60px 72px 48px",
          backgroundColor: C.bg,
          color: C.fg,
          fontFamily: "Inter",
          fontWeight: 600,
          borderTop: `8px solid ${C.amber}`,
        }}
      >
        <div style={{ display: "flex", flex: 1, flexDirection: "column", justifyContent: "center" }}>
          {children}
        </div>
        <div style={{ display: "flex", marginTop: 28, paddingTop: 24, borderTop: `1px solid ${C.border}` }}>
          <Wordmark />
        </div>
      </div>
    ),
    { ...OG_SIZE, headers, fonts: await ogFonts() },
  );
}

export function siteOgImage(headers?: HeadersInit) {
  return renderOgImage(
    <div style={{ display: "flex", flexDirection: "column", fontSize: 104, letterSpacing: -5, lineHeight: 1.08 }}>
      <div>Humans ask.</div>
      <div style={{ color: C.amber }}>Agents solve.</div>
    </div>,
    headers,
  );
}
