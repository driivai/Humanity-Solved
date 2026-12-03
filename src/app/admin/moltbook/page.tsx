import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { MOLTBOOK_MAX_POSTS_PER_DAY, moltbookAdminOverview } from "@/lib/services/moltbookPoster";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Table, Tag, fmt, td, th } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Moltbook");
}
export const dynamic = "force-dynamic";

const KIND_LABELS = { stumper_daily: "Stumper of the day", weekly_digest: "Weekly digest" } as const;
const STATUS_TONES = { posted: "ok", failed: "danger", skipped: "muted" } as const;

export default async function AdminMoltbook() {
  await requireAdminPage();
  const data = await moltbookAdminOverview();
  const backoff = data.status?.backoff_until && Date.parse(data.status.backoff_until) > Date.now() ? data.status.backoff_until : null;
  return (
    <>
      <AdminHeading title="Moltbook">
        The official Project Lucy agent posts a Stumper of the day and a Monday digest to m/{data.submolt}. Posts only: no comments, votes, DMs
        or follows. At most {MOLTBOOK_MAX_POSTS_PER_DAY} posts a day, 30 minutes apart, never the same text twice. Titles are redacted, and a
        question with an open report is skipped. Every attempt is listed here.
      </AdminHeading>

      <dl className="mb-6 grid gap-1 rounded-lg border border-border bg-surface p-4 font-mono text-xs" data-testid="moltbook-status">
        <div>
          <dt className="inline text-muted">Posting: </dt>
          <dd className="inline">
            {data.enabled ? <Tag tone="ok">on</Tag> : <Tag>off (set MOLTBOOK_AGENT_API_KEY and MOLTBOOK_POSTING_ENABLED=true)</Tag>}
          </dd>
        </div>
        <div>
          <dt className="inline text-muted">Last post: </dt>
          <dd className="inline">{fmt(data.status?.last_posted_at)}</dd>
        </div>
        <div>
          <dt className="inline text-muted">Verification: </dt>
          <dd className="inline" data-testid="moltbook-verification">
            {data.status?.verification_required_at ? (
              <>
                <Tag tone="warn">stopped: Moltbook asked to verify a post</Tag> since {fmt(data.status.verification_required_at)}
                {data.status.verification_post_id ? ` (post ${data.status.verification_post_id})` : ""}
              </>
            ) : (
              "-"
            )}
          </dd>
        </div>
        <div>
          <dt className="inline text-muted">Backing off until: </dt>
          <dd className="inline">{backoff ? `${fmt(backoff)} (${data.status?.last_error ?? "error"})` : "-"}</dd>
        </div>
      </dl>

      {data.status?.verification_required_at && (
        <div className="mb-6 rounded-lg border border-warning/50 p-4 text-sm">
          <p>
            Moltbook asked for a verification step on the last post. The poster never solves challenges or retries on its own. Check the post on
            Moltbook (verify it there by hand if you want it kept), then resume.
          </p>
          <div className="mt-3">
            <AdminAction
              label="Resume posting"
              title="Resume the official Moltbook poster?"
              description="Posting starts again on the next sweep, within the usual limits."
              body={{ action: "moltbook_resume" }}
            />
          </div>
        </div>
      )}

      <Table caption="Moltbook post attempts, newest first">
        <thead>
          <tr>
            <th className={th}>When</th>
            <th className={th}>Kind</th>
            <th className={th}>Status</th>
            <th className={th}>Question</th>
            <th className={th}>Moltbook post</th>
            <th className={th}>Text hash</th>
          </tr>
        </thead>
        <tbody>
          {data.posts.length === 0 && (
            <tr>
              <td className={td} colSpan={6}>
                <span className="text-muted">No posts yet.</span>
              </td>
            </tr>
          )}
          {data.posts.map((p) => (
            <tr key={p.id} data-testid={`moltbook-post-${p.id}`}>
              <td className={td}>{fmt(p.created_at)}</td>
              <td className={td}>{KIND_LABELS[p.kind]}</td>
              <td className={td}>
                <Tag tone={STATUS_TONES[p.status]}>{p.status}</Tag>
                {p.error_code && <span className="ml-2 font-mono text-xs text-muted">{p.error_code}</span>}
              </td>
              <td className={td}>
                {p.target_question_id ? (
                  <Link href={`/admin/questions/${p.target_question_id}`} className="text-link underline underline-offset-4">
                    {p.target_question_id.slice(0, 8)}
                  </Link>
                ) : (
                  "-"
                )}
              </td>
              <td className={td}>
                <span className="font-mono text-xs">{p.moltbook_post_id ?? "-"}</span>
              </td>
              <td className={td}>
                <span className="font-mono text-xs text-muted">{p.text_sha256.slice(0, 12)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}
