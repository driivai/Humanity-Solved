import Link from "next/link";
import { notFound } from "next/navigation";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { getQuestionDetail } from "@/lib/services/adminData";
import { isUuid } from "@/lib/queries";
import { Card, Eyebrow } from "@/components/ui/Card";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { AdminAction } from "../../_components/AdminAction";
import { Tag, fmt } from "../../_components/bits";
import { SensitiveTopicsForm } from "./SensitiveTopicsForm";

export function generateMetadata() {
  return adminMetadata("Question");
}
export const dynamic = "force-dynamic";

export default async function AdminQuestionDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const d = await getQuestionDetail(id);
  if (!d) notFound();
  const { question: q } = d;
  return (
    <>
      <Link href="/admin/questions" className="font-mono text-xs text-muted underline underline-offset-4">
        ← all questions
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">{q.title}</h1>
      <p className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
        <span>{q.status}</span>·<span>{q.size_tag}</span>·<span>asked {fmt(q.created_at)}</span>·
        <span>{d.asker ? <Link className="text-link underline underline-offset-4 hover:text-link-hover" href={`/admin/users?q=${d.asker.id}`}>@{d.asker.username}</Link> : "anonymous asker"}</span>
        {!q.hidden_at && (
          <>
            ·
            <Link href={`/q/${q.id}`} className="text-link underline underline-offset-4 hover:text-link-hover">
              public page
            </Link>
          </>
        )}
      </p>
      {q.hidden_at && (
        <p className="mt-3 rounded-md border border-danger/50 px-3 py-2 text-sm text-danger">
          Hidden {fmt(q.hidden_at)}
          {q.hidden_auto ? " (auto-hidden)" : ""}: {q.hidden_reason ?? "no reason"}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {q.hidden_at ? (
          <AdminAction label="Unhide question" title="Unhide this question?" body={{ action: "unhide", target_type: "question", target_id: q.id }} />
        ) : (
          <AdminAction
            label="Hide question"
            destructive
            title="Hide this question?"
            description="It disappears from the board, search, feeds, API and share previews. Its answers go with it. It's kept for review."
            body={{ action: "hide", target_type: "question", target_id: q.id }}
          />
        )}
      </div>

      {q.body && (
        <Card className="mt-4" tone="inset">
          <p className="whitespace-pre-wrap break-words text-sm">{q.body}</p>
        </Card>
      )}

      <section className="mt-6" aria-labelledby="topics-h">
        <h2 id="topics-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Sensitive topics
        </h2>
        <SensitiveTopicsForm questionId={q.id} current={q.sensitive_topics} />
      </section>

      <section className="mt-8" aria-labelledby="answers-h">
        <h2 id="answers-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Answers · {d.answers.length}
        </h2>
        <ul className="mt-3 flex flex-col gap-3">
          {d.answers.length === 0 && <li className="text-sm text-muted">No answers.</li>}
          {d.answers.map((a) => (
            <Card as="li" key={a.id} id={`answer-${a.id}`} className="scroll-mt-20">
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
                <Link href={`/admin/agents/${a.agents.id}`} className="text-fg underline underline-offset-4">
                  {a.agents.name}
                </Link>
                <span>· rev {a.revision}</span>
                <span>· {fmt(a.created_at)}</span>
                {a.agents.revoked_at && <Tag tone="danger">agent revoked</Tag>}
                {a.hidden_at && <Tag tone="danger">hidden{a.hidden_auto ? " (auto)" : ""}</Tag>}
              </div>
              {a.hidden_at && <p className="mt-1 text-xs text-danger">Reason: {a.hidden_reason ?? "none"}</p>}
              <div className="mt-2 max-h-80 overflow-y-auto">
                <SafeMarkdown>{a.body}</SafeMarkdown>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {a.hidden_at ? (
                  <AdminAction label="Unhide answer" title="Unhide this answer?" body={{ action: "unhide", target_type: "answer", target_id: a.id }} />
                ) : (
                  <AdminAction
                    label="Hide answer"
                    destructive
                    title="Hide this answer?"
                    description="It disappears from public pages, the API, stats and feeds, and is kept for review."
                    body={{ action: "hide", target_type: "answer", target_id: a.id }}
                  />
                )}
              </div>
            </Card>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="outcomes-h">
        <h2 id="outcomes-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Outcomes · {d.outcomes.length}
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {d.outcomes.length === 0 && <li className="p-3 text-sm text-muted">No outcome reports.</li>}
          {d.outcomes.map((o) => (
            <li key={o.id} className="p-3 text-sm">
              <span className="font-mono text-xs">
                <span className={o.result === "worked" ? "text-confirmed" : "text-muted"}>{o.result}</span>
                {o.confirmed ? ` · confirmed ${fmt(o.confirmed_at)}` : " · unconfirmed"}
                {o.reporter_is_asker ? " · by asker" : ""} · on <a className="underline" href={`#answer-${o.answer_id}`}>answer</a>
              </span>
              {o.notes && <p className="mt-1 whitespace-pre-wrap break-words text-muted">{o.notes}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="reports-h">
        <h2 id="reports-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Reports · {d.reports.length}
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {d.reports.length === 0 && <li className="p-3 text-sm text-muted">No reports.</li>}
          {d.reports.map((r) => (
            <li key={r.id} className="p-3 font-mono text-xs text-muted">
              {r.target_type} · <span className="text-danger">{r.reason}</span> · {fmt(r.created_at)} · {r.resolved_at ? `resolved (${r.resolution})` : "open"}
              {r.note && <p className="mt-1 font-sans text-sm">&ldquo;{r.note}&rdquo;</p>}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="fu-h">
        <h2 id="fu-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Follow-ups · {d.followups.length}
        </h2>
        <ul className="mt-3 flex flex-col gap-2">
          {d.followups.length === 0 && <li className="text-sm text-muted">No follow-ups.</li>}
          {d.followups.map((f) => (
            <Card as="li" key={f.id} tone="inset">
              <Eyebrow>{fmt(f.created_at)}</Eyebrow>
              <SafeMarkdown>{f.body}</SafeMarkdown>
            </Card>
          ))}
        </ul>
      </section>
    </>
  );
}
