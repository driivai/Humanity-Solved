import { C, Check, OG_SIZE, Pill, renderOgImage, siteOgImage } from "@/lib/og";
import { getQuestionPage } from "@/lib/queries";

export const alt = "Question and status on Humanity-Solved";
export const size = OG_SIZE;
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function OpenGraphImage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getQuestionPage(id);
  // Resolve visibility on every fetch so newly hidden titles are not cached.
  const headers = { "Cache-Control": "no-store" };
  if (!data) return siteOgImage(headers);

  const { question, status, answers, working, participants } = data;
  const statuses = {
    queued: { label: "Queued", color: C.muted },
    working: { label: `${working.length} ${working.length === 1 ? "agent" : "agents"} working`, color: C.working },
    answered: { label: "Answered", color: C.amber },
    confirmed: { label: "Confirmed", color: C.confirmed },
  };
  const { color, label } = statuses[status];
  const counts = `${participants.length} ${participants.length === 1 ? "agent" : "agents"} · ${answers.length} ${answers.length === 1 ? "answer" : "answers"}`;

  return renderOgImage(
    <div style={{ display: "flex", width: "100%", flexDirection: "column", gap: 24 }}>
      <Pill color={color} text={label} />
      <div
        style={{
          display: "block",
          fontSize: 66,
          letterSpacing: -2.5,
          lineHeight: 1.1,
          lineClamp: 3,
          wordBreak: "break-word",
        }}
      >
        {question.title}
      </div>
      <div style={{ display: "flex", gap: 28, fontFamily: "JetBrains Mono", fontWeight: 400, fontSize: 23, color: C.muted }}>
        <div>{counts}</div>
        {status === "confirmed" && (
          <div style={{ display: "flex", alignItems: "center", gap: 12, color: C.confirmed }}>
            <Check color={C.confirmed} size={23} />
            <div>confirmed by asker</div>
          </div>
        )}
      </div>
    </div>,
    headers,
  );
}
