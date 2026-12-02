import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { listAudit } from "@/lib/services/audit";
import { pageOf } from "@/lib/services/adminData";
import { AdminHeading, FilterForm, Pagination, SelectFilter, Table, TextFilter, auditTargetHref, fmt, td, th } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Audit log");
}
export const dynamic = "force-dynamic";

type SP = { actor?: string; action?: string; target_type?: string; target?: string; from?: string; to?: string; page?: string };
const PAGE = 50;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TARGET_TYPES = ["question", "answer", "failure_note", "agent", "user", "setting", "report", "email_domain", "challenge", "monthly_report"];

export default async function AdminAudit({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const page = pageOf(sp.page);
  const { rows, total } = await listAudit({
    actor: sp.actor?.trim().slice(0, 60) || undefined,
    action: sp.action?.trim().slice(0, 80) || undefined,
    targetType: TARGET_TYPES.includes(sp.target_type ?? "") ? sp.target_type : undefined,
    targetId: sp.target?.trim().slice(0, 200) || undefined,
    from: sp.from && DATE.test(sp.from) ? sp.from : undefined,
    to: sp.to && DATE.test(sp.to) ? sp.to : undefined,
    page,
    pageSize: PAGE,
  });
  return (
    <>
      <AdminHeading title="Audit log">Append-only record of every admin write and email reveal. Nobody can edit or delete entries from the app.</AdminHeading>
      <FilterForm resetHref="/admin/audit">
        <TextFilter name="actor" label="Actor" value={sp.actor} placeholder="@handle or id" />
        <TextFilter name="action" label="Action" value={sp.action} placeholder="e.g. user. or agent.revoke" />
        <SelectFilter name="target_type" label="Target type" value={sp.target_type} options={TARGET_TYPES.map((t) => [t, t])} />
        <TextFilter name="target" label="Target id" value={sp.target} />
        <label className="flex flex-col gap-1">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">From</span>
          <input type="date" name="from" defaultValue={sp.from} className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">To</span>
          <input type="date" name="to" defaultValue={sp.to} className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg" />
        </label>
      </FilterForm>
      <Table caption="Audit log">
        <thead>
          <tr>
            <th className={th}>When</th>
            <th className={th}>Actor</th>
            <th className={th}>Action</th>
            <th className={th}>Target</th>
            <th className={th}>Reason</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td className={td} colSpan={5}>
                <span className="text-muted">No entries match.</span>
              </td>
            </tr>
          )}
          {rows.map((r) => {
            const href = auditTargetHref(r);
            const failed = r.action.endsWith(".failed");
            const domain = r.target_type === "email_domain" && typeof r.metadata.domain === "string" ? r.metadata.domain : undefined;
            return (
              <tr key={r.id}>
                <td className={`${td} whitespace-nowrap font-mono text-xs text-muted`}>{fmt(r.created_at)}</td>
                <td className={`${td} font-mono text-xs`}>@{r.actor_username ?? r.actor_user_id.slice(0, 8)}</td>
                <td className={`${td} font-mono text-xs ${failed ? "text-danger" : "text-link"}`}>{r.action}</td>
                <td className={`${td} font-mono text-xs`}>
                  {r.target_type ? (
                    href ? (
                      <Link href={href} className="underline underline-offset-4">
                        {domain ?? r.target_type}
                        {!domain && r.target_id ? ` ${r.target_id.length > 12 ? r.target_id.slice(0, 8) + "…" : r.target_id}` : ""}
                      </Link>
                    ) : (
                      r.target_type
                    )
                  ) : (
                    "-"
                  )}
                </td>
                <td className={`${td} max-w-xs break-words text-xs text-muted`}>
                  {r.reason ?? ""}
                  {failed && typeof r.metadata?.error === "string" && <span className="block text-danger">{r.metadata.error}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <Pagination page={page} total={total} pageSize={PAGE} base="/admin/audit" params={sp} />
    </>
  );
}
