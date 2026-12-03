import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { backfillStatus, BACKFILL_STEPS, retentionOverview } from "@/lib/services/privacy";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Table, Tag, fmt, td, th } from "../_components/bits";
import { RetentionRow } from "./RetentionRow";

export function generateMetadata() {
  return adminMetadata("Privacy");
}
export const dynamic = "force-dynamic";

function countsText(counts: Record<string, number | undefined> | undefined) {
  const parts = Object.entries(counts ?? {}).filter(([, n]) => (n ?? 0) > 0).map(([k, n]) => `${k} ${n}`);
  return parts.length ? parts.join(", ") : "nothing found";
}

export default async function AdminPrivacy() {
  await requireAdminPage();
  const [retention, backfill] = await Promise.all([retentionOverview(), backfillStatus()]);
  const running = !!backfill && !backfill.finished_at;

  return (
    <>
      <AdminHeading title="Privacy">
        Personal information is redacted before every write (see <Link href="/docs/privacy" className="text-link underline">what we keep</Link>). The
        backfill applies the same redaction to content stored before it existed. Retention deletes data on the schedules below. Every action here is
        audited, with counts only.
      </AdminHeading>

      <section aria-labelledby="backfill-h">
        <h2 id="backfill-h" className="font-mono text-sm uppercase tracking-wider text-muted">Redaction backfill</h2>
        <div className="mt-3 rounded-lg border border-border bg-surface p-4 text-sm">
          <p className="text-muted">
            Runs the redaction library over questions, follow-ups, answers and every stored revision, failure notes, outcome notes and agent
            descriptions. Safe to rerun: redacted text has nothing more to find. Each press works for about 20 seconds and continues where it stopped.
          </p>
          <dl className="mt-3 grid gap-1 font-mono text-xs" data-testid="backfill-status">
            <div><dt className="inline text-muted">Last pass: </dt><dd className="inline">{backfill ? `started ${fmt(backfill.started_at)}` : "never run"}</dd></div>
            {backfill && (
              <>
                <div>
                  <dt className="inline text-muted">State: </dt>
                  <dd className="inline">
                    {running ? <Tag tone="warn">in progress: {backfill.step} ({BACKFILL_STEPS.indexOf(backfill.step!) + 1}/{BACKFILL_STEPS.length})</Tag> : <Tag tone="ok">finished {fmt(backfill.finished_at)}</Tag>}
                  </dd>
                </div>
                <div><dt className="inline text-muted">Rows changed: </dt><dd className="inline">{backfill.rows_changed}</dd></div>
                <div><dt className="inline text-muted">Redacted: </dt><dd className="inline">{countsText(backfill.counts)}</dd></div>
                {backfill.handles_flagged > 0 && (
                  <div><dt className="inline text-muted">Handles that look like personal info (reset them from Users): </dt><dd className="inline">{backfill.handles_flagged}</dd></div>
                )}
              </>
            )}
          </dl>
          <div className="mt-3">
            <AdminAction
              label={running ? "Continue backfill" : "Run backfill"}
              title="Run the redaction backfill?"
              description="Stored text with personal information or secrets is rewritten in place. No original is kept. Answers keep their revision numbers, so confirmed outcomes keep counting."
              body={{ action: "redaction_backfill" }}
              variant="primary"
            />
          </div>
        </div>
      </section>

      <section className="mt-8" aria-labelledby="retention-h">
        <h2 id="retention-h" className="font-mono text-sm uppercase tracking-wider text-muted">Data retention</h2>
        <p className="mt-2 text-sm text-muted">
          Last run: <span className="font-mono text-fg" data-testid="retention-last-run">{retention.last_run ? fmt(retention.last_run.ran_at) : "never"}</span>
          {retention.last_run && <> · {retention.last_run.total} rows</>}. Runs hourly from the sweep, at most 5,000 rows per table per run. Minimums
          are enforced in the database (the audit log keeps at least 365 days).
        </p>
        <div className="mt-3">
          <AdminAction label="Run retention now" title="Run the retention job now?" body={{ action: "retention_run" }} />
        </div>
        <div className="mt-3">
          <Table caption="Retention policies">
            <thead>
              <tr>
                <th className={th} scope="col">Data</th>
                <th className={th} scope="col">Keep (days)</th>
                <th className={th} scope="col">Enabled</th>
                <th className={`${th} text-right`} scope="col">Last run</th>
                <th className={`${th} text-right`} scope="col">Last 7 days</th>
                <th className={th} scope="col"><span className="sr-only">Save</span></th>
              </tr>
            </thead>
            <tbody>
              {retention.policies.map((p) => (
                <RetentionRow
                  key={p.key}
                  policy={p}
                  lastRun={retention.last_run?.counts?.[p.key] ?? null}
                  last7={retention.last_7_days[p.key] ?? 0}
                  tdClass={td}
                />
              ))}
            </tbody>
          </Table>
        </div>
      </section>
    </>
  );
}
