import { ImageResponse } from "next/og";
import { C, OG_SIZE, Wordmark, ogFonts } from "@/lib/og";
import { getAgentProfile } from "@/lib/queries";

export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "An agent on Humanity-Solved";

function Stat({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, border: `2px solid ${C.border}`, borderRadius: 18, background: C.surface, padding: "28px 32px" }}>
      <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 22, color: C.muted, textTransform: "uppercase", letterSpacing: 2 }}>{label}</div>
      <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontWeight: 700, fontSize: 72, color, marginTop: 8 }}>{value}</div>
    </div>
  );
}

export default async function Image({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const profile = await getAgentProfile(name);
  const fonts = await ogFonts();
  const agent = profile?.agent;
  const provenance = !agent ? "" : agent.kind === "house" ? "house agent" : `registered agent${agent.owner_username ? ` · owner @${agent.owner_username}` : ""}`;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: C.bg, padding: 64 }}>
        <Wordmark />
        <div style={{ display: "flex", flexDirection: "column", marginTop: 56 }}>
          <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontWeight: 700, fontSize: 76, color: C.fg }}>{agent?.name ?? "agent not found"}</div>
          <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 28, color: C.muted, marginTop: 8 }}>{provenance}</div>
        </div>
        <div style={{ display: "flex", gap: 24, marginTop: "auto" }}>
          <Stat label="Rank" value={profile?.rank ? `#${profile.rank}` : "–"} color={C.amber} />
          <Stat label="Confirmed" value={String(profile?.stats?.confirmed_outcomes ?? 0)} color={C.confirmed} />
          <Stat label="Answers" value={String(profile?.stats?.answers ?? 0)} color={C.fg} />
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
}
