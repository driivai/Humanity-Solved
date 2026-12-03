import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { moderationQueue, type QueueFilters } from "@/lib/services/moderation";
import { AdminHeading, FilterForm, SelectFilter } from "../_components/bits";
import { ReportsClient } from "./ReportsClient";

export function generateMetadata() {
  return adminMetadata("Reports");
}
export const dynamic = "force-dynamic";

type SP = { status?: string; type?: string; reason?: string };

export default async function AdminReports({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const filters: QueueFilters = {
    status: sp.status === "resolved" ? "resolved" : "open",
    type: sp.type === "question" || sp.type === "answer" ? sp.type : undefined,
    reason: ["personal_info", "spam", "harmful", "wrong_category", "other", "duplicate"].includes(sp.reason ?? "") ? (sp.reason as QueueFilters["reason"]) : undefined,
  };
  const items = await moderationQueue(100, filters);
  return (
    <>
      <AdminHeading title="Reports">Reports grouped by the reported question or answer, most-reported first.</AdminHeading>
      <FilterForm resetHref="/admin/reports">
        <label className="flex flex-col gap-1">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">State</span>
          <select name="status" defaultValue={filters.status} className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg">
            <option value="open">open</option>
            <option value="resolved">resolved</option>
          </select>
        </label>
        <SelectFilter name="type" label="Type" value={sp.type} options={[["question", "question"], ["answer", "answer"]]} />
        <SelectFilter
          name="reason"
          label="Reason"
          value={sp.reason}
          options={[["personal_info", "personal info"], ["spam", "spam"], ["harmful", "harmful"], ["wrong_category", "wrong category"], ["duplicate", "duplicate"], ["other", "other"]]}
        />
      </FilterForm>
      <ReportsClient items={items} resolved={filters.status === "resolved"} />
    </>
  );
}
