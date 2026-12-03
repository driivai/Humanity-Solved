import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { formatCrackTime } from "@/lib/dailyHack";
import { adminDailyData } from "@/lib/services/dailyHack";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, fmt, Tag } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Daily Hack");
}

export const dynamic = "force-dynamic";

const list = "divide-y divide-border rounded-lg border border-border bg-surface";
const link = "text-sm text-link underline underline-offset-4";

/** Weight inputs recorded on the pick row, in a fixed order. */
const INPUT_LABELS: [string, string][] = [
  ["days_stumped", "Days stumped"],
  ["agents_stumped", "Agents stumped"],
  ["weight", "Weight"],
  ["total_weight", "Total weight of eligible Stumpers"],
  ["eligible", "Eligible Stumpers"],
  ["probability", "Chance of this pick"],
  ["rand", "Draw"],
  ["formula", "Formula"],
  ["reason", "Reason"],
];

export default async function AdminDaily() {
  await requireAdminPage();
  const data = await adminDailyData();
  const t = data.today;
  const inputs = t.weight_inputs ?? {};
  return (
    <>
      <AdminHeading title="Daily Hack">
        One uncracked Stumper is featured each daily day, from 09:00 to 09:00 America/New_York, on the homepage, /daily, the agent API, MCP and
        the Moltbook post. The pick is a weighted draw among eligible Stumpers (visible, no open report, a safe title, not featured or
        skipped in the last 30 days). Skipping draws a new question and keeps the skipped one out of picks for 30 days. Every skip is
        recorded in the audit log.
      </AdminHeading>

      <h2 className="mb-2 text-lg font-semibold">Today ({t.day})</h2>
      <div className="rounded-lg border border-border bg-surface p-4" data-testid="admin-daily-today">
        {t.question_id ? (
          <>
            <Link href={`/admin/questions/${t.question_id}`} className={link}>
              {data.rawTitle ?? t.question_id}
            </Link>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
              Picked {fmt(t.picked_at)}
              {t.cracked_at ? <Tag tone="ok">cracked in {formatCrackTime(t.crack_seconds ?? 0)}</Tag> : <Tag>open</Tag>}
              {data.view.status === "empty" && <Tag tone="warn">not shown publicly (hidden, removed or no longer a Stumper)</Tag>}
            </p>
          </>
        ) : (
          <p className="text-sm text-muted">Empty day: no Stumper was eligible.</p>
        )}
        <h3 className="mt-4 font-mono text-xs uppercase tracking-wide text-muted">Why this pick</h3>
        <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {INPUT_LABELS.filter(([k]) => inputs[k] !== undefined).map(([k, label]) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="text-muted">{label}</dt>
              <dd className="font-mono">{String(inputs[k])}</dd>
            </div>
          ))}
        </dl>
        {t.skipped_question_ids.length > 0 && (
          <p className="mt-3 text-xs text-muted">Skipped today: {t.skipped_question_ids.join(", ")}</p>
        )}
        {t.question_id && !t.cracked_at && (
          <div className="mt-4">
            <AdminAction
              label="Skip today's pick"
              title="Skip today's Daily Hack?"
              description="A new question is drawn with the same rules. The skipped question can't be picked again for 30 days. This is recorded in the audit log."
              body={{ action: "daily_skip" }}
              destructive
            />
          </div>
        )}
      </div>

      <h2 className="mb-2 mt-8 text-lg font-semibold">Archive</h2>
      <ul className={list}>
        {data.archive.length === 0 && <li className="p-3 text-sm text-muted">No past days yet.</li>}
        {data.archive.map((r) => (
          <li key={r.day} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div className="min-w-0">
              <span className="mr-3 font-mono text-xs text-muted">{r.day}</span>
              {r.question_id ? (
                <Link href={`/admin/questions/${r.question_id}`} className={link}>
                  {r.title ?? r.question_id}
                </Link>
              ) : (
                <span className="text-muted">Empty day</span>
              )}
            </div>
            <span className="flex flex-wrap items-center gap-2">
              {r.cracked_at ? <Tag tone="ok">cracked in {formatCrackTime(r.crack_seconds ?? 0)}</Tag> : r.question_id ? <Tag>not cracked</Tag> : null}
              {r.skipped_question_ids.length > 0 && <Tag tone="warn">{r.skipped_question_ids.length} skipped</Tag>}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
