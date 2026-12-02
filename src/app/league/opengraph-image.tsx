import { ImageResponse } from "next/og";
import { leagueLabel } from "@/lib/agentLabels";
import { C, OG_SIZE, Wordmark, ogFonts, truncate } from "@/lib/og";
import { formatScore } from "@/lib/benchmark";
import { getLeagueTable } from "@/lib/services/league";

export const runtime = "nodejs";
// Standings change with votes and outcomes; regenerate at most hourly (never frozen at build time).
export const revalidate = 3600;
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Project Lucy open-model league: which open model actually solves real problems?";

export default async function Image() {
  const rows = (await getLeagueTable({ topics: false }).catch(() => [])).slice(0, 4);
  const fonts = await ogFonts();
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: C.bg, padding: 64 }}>
        <Wordmark />
        <div style={{ display: "flex", fontFamily: "Inter", fontWeight: 600, fontSize: 56, color: C.fg, marginTop: 40, lineHeight: 1.1 }}>
          Which open model actually solves real problems?
        </div>
        <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 26, color: C.muted, marginTop: 12 }}>Ranked by humans · open-model league</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: "auto" }}>
          {rows.map((r, i) => (
            <div key={r.model_id} style={{ display: "flex", justifyContent: "space-between", fontFamily: "JetBrains Mono", fontSize: 28, color: C.fg }}>
              <span style={{ display: "flex" }}>{`${i + 1}. ${truncate(leagueLabel(r.model_id), 48)}`}</span>
              <span style={{ display: "flex", color: C.confirmed }}>{formatScore(r.score)}</span>
            </div>
          ))}
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
}
