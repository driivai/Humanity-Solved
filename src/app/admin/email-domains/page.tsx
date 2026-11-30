import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { pageOf, PAGE_SIZE } from "@/lib/services/adminData";
import { adminClient } from "@/lib/supabase/admin";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Pagination, fmt } from "../_components/bits";
import { BlockDomainForm } from "./BlockDomainForm";

export function generateMetadata() {
  return adminMetadata("Email domains");
}

export const dynamic = "force-dynamic";

export default async function AdminEmailDomains({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireAdminPage();
  const page = pageOf((await searchParams).page);
  const start = (page - 1) * PAGE_SIZE;
  const { data, count, error } = await adminClient()
    .from("blocked_email_domains")
    .select("domain, added_at", { count: "exact" })
    .order("domain")
    .range(start, start + PAGE_SIZE - 1);
  const entries = data ?? [];

  return (
    <>
      <AdminHeading title="Blocked email domains">
        Add domains and their subdomains to the bundled disposable-email blocklist. Changes are recorded in the audit log.
      </AdminHeading>
      <BlockDomainForm />
      {error ? (
        <p role="alert" className="text-sm text-danger">Couldn&apos;t load blocked domains.</p>
      ) : (
        <>
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {entries.length === 0 && <li className="p-3 text-sm text-muted">No added domains on this page.</li>}
            {entries.map((entry) => (
              <li key={entry.domain} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="break-all font-mono text-sm">{entry.domain}</p>
                  <p className="text-xs text-muted">{fmt(entry.added_at)}</p>
                </div>
                <AdminAction label="Remove block" title={`Remove the block for ${entry.domain}?`}
                  reasonRequired body={{ action: "set_blocked_email_domain", domain: entry.domain, blocked: false }} />
              </li>
            ))}
          </ul>
          <Pagination page={page} total={count ?? 0} pageSize={PAGE_SIZE} base="/admin/email-domains" params={{}} />
        </>
      )}
    </>
  );
}
