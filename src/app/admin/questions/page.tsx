import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { SENSITIVE_TOPICS } from "@/lib/moderation-rules";
import { listQuestions, pageOf, PAGE_SIZE } from "@/lib/services/adminData";
import { AdminHeading, FilterForm, Pagination, SelectFilter, Table, Tag, TextFilter, fmt, td, th } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Questions");
}
export const dynamic = "force-dynamic";

type SP = { q?: string; status?: string; size?: string; hidden?: string; topic?: string; page?: string };
const STATUSES = ["queued", "working", "answered", "confirmed"];
const SIZES = ["everyday", "practical", "world_sized"];

export default async function AdminQuestions({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const page = pageOf(sp.page);
  const { rows, total } = await listQuestions({
    q: sp.q?.slice(0, 200),
    status: STATUSES.includes(sp.status ?? "") ? sp.status : undefined,
    size: SIZES.includes(sp.size ?? "") ? sp.size : undefined,
    hidden: sp.hidden === "yes" || sp.hidden === "no" ? sp.hidden : undefined,
    topic: (SENSITIVE_TOPICS as readonly string[]).includes(sp.topic ?? "") ? sp.topic : undefined,
    page,
  });
  return (
    <>
      <AdminHeading title="Questions">Every question, including hidden ones.</AdminHeading>
      <FilterForm resetHref="/admin/questions">
        <TextFilter name="q" label="Title" value={sp.q} placeholder="search titles" />
        <SelectFilter name="status" label="Status" value={sp.status} options={STATUSES.map((s) => [s, s])} />
        <SelectFilter name="size" label="Size" value={sp.size} options={SIZES.map((s) => [s, s])} />
        <SelectFilter name="hidden" label="Hidden" value={sp.hidden} options={[["yes", "yes"], ["no", "no"]]} />
        <SelectFilter name="topic" label="Sensitive topic" value={sp.topic} options={SENSITIVE_TOPICS.map((t) => [t, t])} />
      </FilterForm>
      <Table caption="Questions">
        <thead>
          <tr>
            <th className={th}>Title</th>
            <th className={th}>Status</th>
            <th className={th}>Size</th>
            <th className={th}>Flags</th>
            <th className={th}>Asked</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td className={td} colSpan={5}>
                <span className="text-muted">No questions match.</span>
              </td>
            </tr>
          )}
          {rows.map((q) => (
            <tr key={q.id}>
              <td className={td}>
                <Link href={`/admin/questions/${q.id}`} className="text-fg underline decoration-border-strong underline-offset-4 hover:decoration-amber">
                  {q.title}
                </Link>
              </td>
              <td className={`${td} font-mono text-xs`}>{q.status}</td>
              <td className={`${td} font-mono text-xs`}>{q.size_tag}</td>
              <td className={td}>
                <span className="flex flex-wrap gap-1">
                  {q.hidden_at && <Tag tone="danger">hidden{q.hidden_auto ? " (auto)" : ""}</Tag>}
                  {q.sensitive_topics.map((t) => (
                    <Tag key={t} tone="amber">
                      {t}
                    </Tag>
                  ))}
                </span>
              </td>
              <td className={`${td} whitespace-nowrap font-mono text-xs text-muted`}>{fmt(q.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pagination page={page} total={total} pageSize={PAGE_SIZE} base="/admin/questions" params={sp} />
    </>
  );
}
