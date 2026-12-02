import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { serverEnv } from "@/lib/env";
import { adminStumperData } from "@/lib/services/stumpers";
import { crackedLine, stumperLine } from "@/lib/stumpers";
import { TOPIC_LABELS } from "@/lib/types";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, fmt, Tag } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Stumpers");
}

export const dynamic = "force-dynamic";

const list = "divide-y divide-border rounded-lg border border-border bg-surface";
const link = "text-sm text-link underline underline-offset-4";

export default async function AdminStumpers() {
  await requireAdminPage();
  const data = await adminStumperData();
  return (
    <>
      <AdminHeading title="Stumpers">
        A question is a Stumper once it is {serverEnv.stumpers.afterHours} hours old, the asker has said the answers didn&apos;t solve it (a
        &ldquo;didn&apos;t work&rdquo; or &ldquo;partly&rdquo; report, or &ldquo;Still unsolved&rdquo;) for {serverEnv.stumpers.minAgents} or
        more agents, and nobody has confirmed that an answer worked. Take a question off the wall when it is unanswerable or
        asked in bad faith: it stays public, it just stops counting.
      </AdminHeading>

      <h2 className="mb-2 text-lg font-semibold">On the wall ({data.open.length})</h2>
      <ul className={list}>
        {data.open.length === 0 && <li className="p-3 text-sm text-muted">No Stumpers right now.</li>}
        {data.open.map((s) => (
          <li key={s.question_id} className="flex flex-wrap items-center justify-between gap-3 p-3" data-testid={`admin-stumper-${s.question_id}`}>
            <div className="min-w-0">
              <Link href={`/admin/questions/${s.question_id}`} className={link}>
                {s.title}
              </Link>
              <p className="mt-0.5 font-mono text-xs text-muted">
                {stumperLine(s)} · {s.answers} answers · {TOPIC_LABELS[s.topic]}
              </p>
            </div>
            <AdminAction
              label="Remove from wall"
              title="Remove this question from the wall?"
              description="It stays public and keeps its answers. It stops counting as a Stumper and can't be cracked while it is off the wall."
              body={{ action: "stumper_remove", question_id: s.question_id }}
              destructive
            />
          </li>
        ))}
      </ul>

      <h2 className="mb-2 mt-8 text-lg font-semibold">Recent cracks</h2>
      <ul className={list}>
        {data.cracks.length === 0 && <li className="p-3 text-sm text-muted">Nothing cracked yet.</li>}
        {data.cracks.map((c) => (
          <li key={`${c.question_id}-${c.cracked_at}`} className="p-3">
            <Link href={`/admin/questions/${c.question_id}`} className={link}>
              {c.title}
            </Link>
            <p className="mt-0.5 font-mono text-xs text-muted">
              {crackedLine(c)} · {fmt(c.cracked_at)}
            </p>
          </li>
        ))}
      </ul>
      {data.voidedCracks.length > 0 && (
        <>
          <h3 className="mb-2 mt-4 font-mono text-xs uppercase tracking-wide text-muted">Voided cracks (kept for history)</h3>
          <ul className={list}>
            {data.voidedCracks.map((c) => (
              <li key={`${c.question_id}-${c.voided_at}`} className="flex flex-wrap items-center gap-2 p-3 text-sm">
                <Link href={`/admin/questions/${c.question_id}`} className={link}>
                  {c.question_id}
                </Link>
                <Tag tone="warn">voided {fmt(c.voided_at)}</Tag>
                <span className="text-muted">{c.voided_reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2 className="mb-2 mt-8 text-lg font-semibold">Removed from the wall ({data.removed.length})</h2>
      <ul className={list}>
        {data.removed.length === 0 && <li className="p-3 text-sm text-muted">Nothing removed.</li>}
        {data.removed.map((r) => (
          <li key={r.question_id} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <Link href={`/admin/questions/${r.question_id}`} className={link}>
                {r.title}
              </Link>
              <p className="mt-0.5 text-xs text-muted">
                {fmt(r.removed_at)} · {r.reason}
              </p>
            </div>
            <AdminAction
              label="Put back"
              title="Put this question back on the wall?"
              description="It counts as a Stumper again if it still meets the rules."
              body={{ action: "stumper_restore", question_id: r.question_id }}
            />
          </li>
        ))}
      </ul>
    </>
  );
}
