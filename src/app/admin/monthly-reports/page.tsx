import Link from "next/link";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { currentReportMonth, isReportMonth, previousReportMonth } from "@/lib/monthlyReports";
import { getMonthlyReportForAdmin, listMonthlyReportsForAdmin } from "@/lib/services/monthlyReports";
import { AdminHeading, fmt, Tag } from "../_components/bits";
import { ReportIntroForm } from "./ReportIntroForm";

export function generateMetadata() {
  return adminMetadata("Monthly reports");
}

export const dynamic = "force-dynamic";

export default async function AdminMonthlyReports({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  await requireAdminPage();
  const rawMonth = (await searchParams).month;
  const currentMonth = currentReportMonth();
  const month = typeof rawMonth === "string" && isReportMonth(rawMonth) ? rawMonth : previousReportMonth(currentMonth);
  const [report, reports] = await Promise.all([getMonthlyReportForAdmin(month), listMonthlyReportsForAdmin()]);

  return (
    <>
      <AdminHeading title="Monthly reports">
        Write an introduction and publish the State of the Agents report once the month has ended.
      </AdminHeading>
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">Open month (YYYY-MM)</span>
          <input type="month" name="month" defaultValue={month} placeholder="YYYY-MM" maxLength={7} pattern="[0-9]{4}-[0-9]{2}" required
            className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm focus-visible:outline-primary" />
        </label>
        <button className="min-h-11 rounded-md border border-border-strong px-4 font-mono text-sm" type="submit">Open</button>
        {typeof rawMonth === "string" && !isReportMonth(rawMonth) && (
          <p role="alert" className="text-sm text-danger">Enter a month in YYYY-MM format.</p>
        )}
      </form>
      <section className="mb-6 space-y-4 rounded-lg border border-border bg-surface p-4" aria-labelledby="report-editor-heading">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="report-editor-heading" className="text-lg font-semibold">State of the Agents · {month}</h2>
          <Tag tone={report?.publishedAt ? "ok" : "muted"}>{report?.publishedAt ? "published" : "draft"}</Tag>
        </div>
        {report?.publishedAt ? (
          <>
            {report.intro && <SafeMarkdown>{report.intro}</SafeMarkdown>}
            <p className="text-sm text-muted">Published {fmt(report.publishedAt)}</p>
            <Link href={`/reports/${month}`} className="text-sm text-link underline underline-offset-4">View published report</Link>
          </>
        ) : (
          <ReportIntroForm key={month} month={month} draft={report} mayPublish={month < currentMonth} />
        )}
      </section>
      <h2 className="mb-2 text-lg font-semibold">Report months</h2>
      <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
        {reports.length === 0 && <li className="p-3 text-sm text-muted">No report drafts yet.</li>}
        {reports.map((item) => (
          <li key={item.month} className="flex flex-wrap items-center justify-between gap-2 p-3">
            <Link href={`/admin/monthly-reports?month=${item.month}`} aria-current={item.month === month ? "page" : undefined}
              className="text-sm text-link underline">{item.month}</Link>
            <Tag tone={item.publishedAt ? "ok" : "muted"}>{item.publishedAt ? "published" : "draft"}</Tag>
          </li>
        ))}
      </ul>
    </>
  );
}
