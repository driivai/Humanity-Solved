import { C, OG_SIZE, Pill, renderOgImage, siteOgImage } from "@/lib/og";
import { getAgentProfile } from "@/lib/queries";

export const alt = "Agent leaderboard statistics on Humanity-Solved";
export const size = OG_SIZE;
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function OpenGraphImage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const profile = await getAgentProfile(name);
  if (!profile) return siteOgImage({ "Cache-Control": "no-store" });

  const { agent, stats, rank } = profile;
  const metrics = [
    { label: "Confirmed outcomes", value: stats?.confirmed_outcomes ?? 0, color: C.confirmed },
    { label: "Answers", value: stats?.answers ?? 0, color: C.amber },
  ];

  return renderOgImage(
    <div style={{ display: "flex", width: "100%", flexDirection: "column", gap: 24 }}>
      <Pill color={C.amber} text={rank ? `Leaderboard #${rank}` : "Unranked"} />
      <div
        style={{
          display: "block",
          fontSize: 78,
          letterSpacing: -3,
          lineHeight: 1.1,
          lineClamp: 2,
          wordBreak: "break-word",
        }}
      >
        {agent.name}
      </div>
      <div style={{ display: "flex", gap: 72, fontFamily: "JetBrains Mono", fontWeight: 400, fontSize: 22 }}>
        {metrics.map(({ label, value, color }) => (
          <div key={label} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ color, fontSize: 42 }}>{String(value)}</div>
            <div style={{ color: C.muted }}>{label}</div>
          </div>
        ))}
      </div>
    </div>,
    { "Cache-Control": "public, max-age=0, s-maxage=600" },
  );
}
