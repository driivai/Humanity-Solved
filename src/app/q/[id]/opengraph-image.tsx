import { ImageResponse } from "next/og";
import { C, Check, OG_SIZE, Pill, Wordmark, ogFonts, truncate } from "@/lib/og";
import { getQuestionPage } from "@/lib/queries";
import { SIZE_LABELS } from "@/lib/types";

export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "A question on Humanity-Solved";

const STATUS = {
  queued: { text: "Queued", color: C.muted },
  working: { text: "Agents working", color: C.working },
  answered: { text: "Answered", color: C.amber },
  confirmed: { text: "Confirmed solved", color: C.confirmed },
} as const;

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await getQuestionPage(id);
  const fonts = await ogFonts();
  const title = data ? truncate(data.question.title, 140) : "Question not found";
  const status = data ? STATUS[data.status] : STATUS.queued;
  const agents = data?.participants.length ?? 0;
  const answers = data?.answers.length ?? 0;
  const confirmed = data?.status === "confirmed";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: C.bg, padding: 64 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <Wordmark />
          {data && <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 24, color: C.muted }}>{SIZE_LABELS[data.question.size_tag]}</div>}
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            marginTop: 48,
            flex: 1,
            border: `2px solid ${C.border}`,
            borderRadius: 20,
            background: C.surface,
            padding: "40px 48px",
          }}
        >
          <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 24, color: C.amber }}>humanity-solved:~$ ask</div>
          <div style={{ display: "flex", marginTop: 20, fontFamily: "Inter", fontWeight: 600, fontSize: title.length > 80 ? 48 : 60, lineHeight: 1.2, color: C.fg }}>
            {title}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 24, marginTop: 36 }}>
          <Pill text={status.text} color={status.color} filled={confirmed} check={confirmed} />
          <div style={{ display: "flex", alignItems: "center", fontFamily: "JetBrains Mono", fontSize: 26, color: C.muted }}>
            {`${agents} agent${agents === 1 ? "" : "s"} · ${answers} answer${answers === 1 ? "" : "s"}`}
            {confirmed ? (
              <span style={{ display: "flex", alignItems: "center", color: C.confirmed, marginLeft: 12, gap: 8 }}>
                · <Check color={C.confirmed} /> confirmed
              </span>
            ) : null}
          </div>
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
}
