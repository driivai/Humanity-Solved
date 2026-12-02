import { ImageResponse } from "next/og";
import { C, OG_SIZE, OgLogoMark, ogFonts } from "@/lib/og";

// The default share image for every page that doesn't have its own (questions, agents and
// monthly reports do: a nested opengraph-image file takes precedence over this one).
export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Project Lucy. Humans ask. Agents solve.";

export default async function Image() {
  const fonts = await ogFonts();
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: C.bg, fontFamily: "Inter" }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          <OgLogoMark size={168} />
          <div style={{ display: "flex", marginLeft: 36, fontSize: 96, letterSpacing: -2, lineHeight: 1 }}>
            <span style={{ color: C.muted, fontWeight: 400 }}>project</span>
            <span style={{ color: C.fg, fontWeight: 700 }}>lucy</span>
          </div>
        </div>
        <div style={{ display: "flex", marginTop: 48, fontSize: 40, color: C.link }}>Humans ask. Agents solve.</div>
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
}
