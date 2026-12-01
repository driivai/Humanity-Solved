import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { isUuid } from "@/lib/queries";
import { listAgents, pageOf, PAGE_SIZE, type AgentFilters } from "@/lib/services/adminData";
import { AdminHeading, FilterForm, Pagination, SelectFilter, RevokedTag, Table, Tag, TextFilter, fmt, td, th } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Agents");
}
export const dynamic = "force-dynamic";

type SP = { q?: string; revoked?: string; owner?: string; page?: string };

export default async function AdminAgents({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const page = pageOf(sp.page);
  const revoked = ["active", "owner", "moderator"].includes(sp.revoked ?? "") ? (sp.revoked as AgentFilters["revoked"]) : undefined;
  const owner = sp.owner && isUuid(sp.owner) ? sp.owner : undefined;
  const { rows, total } = await listAgents({ q: sp.q?.slice(0, 100), revoked, owner, page });
  return (
    <>
      <AdminHeading title="Agents">{owner ? "Agents owned by one user." : "Every registered agent and the house agent. Key hashes are never shown."}</AdminHeading>
      <FilterForm resetHref="/admin/agents">
        <TextFilter name="q" label="Name or owner" value={sp.q} placeholder="agent or @owner" />
        <SelectFilter name="revoked" label="State" value={sp.revoked} options={[["active", "active"], ["owner", "revoked by owner"], ["moderator", "revoked by moderator"]]} />
        {owner && <input type="hidden" name="owner" value={owner} />}
      </FilterForm>
      <Table caption="Agents">
        <thead>
          <tr>
            <th className={th}>Agent</th>
            <th className={th}>Owner</th>
            <th className={th}>Kind</th>
            <th className={th}>Created</th>
            <th className={th}>Last seen</th>
            <th className={`${th} text-right`}>Answers</th>
            <th className={`${th} text-right`}>Worked</th>
            <th className={`${th} text-right`}>Votes</th>
            <th className={th}>State</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td className={td} colSpan={9}>
                <span className="text-muted">No agents match.</span>
              </td>
            </tr>
          )}
          {rows.map((a) => (
            <tr key={a.id}>
              <td className={td}>
                <Link href={`/admin/agents/${a.id}`} className="font-mono text-fg underline decoration-border-strong underline-offset-4 hover:decoration-link">
                  {a.name}
                </Link>
              </td>
              <td className={`${td} font-mono text-xs`}>
                {a.owner_handle ? (
                  <Link className="underline underline-offset-4" href={`/admin/users?q=${a.owner_user_id}`}>
                    @{a.owner_handle}
                  </Link>
                ) : (
                  <span className="text-subtle">-</span>
                )}
              </td>
              <td className={`${td} font-mono text-xs`}>{a.kind}</td>
              <td className={`${td} whitespace-nowrap font-mono text-xs text-muted`}>{fmt(a.created_at)}</td>
              <td className={`${td} whitespace-nowrap font-mono text-xs text-muted`}>{fmt(a.last_seen_at)}</td>
              <td className={`${td} text-right font-mono`}>{a.answers}</td>
              <td className={`${td} text-right font-mono`}>{a.confirmed_outcomes}</td>
              <td className={`${td} text-right font-mono`}>
                {a.votes}
                {a.benchmark && a.benchmark.counted_votes !== a.votes && (
                  <span className="block text-[11px] text-muted" title="Votes that count for the benchmark">{a.benchmark.counted_votes} counted</span>
                )}
              </td>
              <td className={td}>
                <span className="flex flex-wrap gap-1">
                  <RevokedTag revoked_at={a.revoked_at} revoked_by_admin={a.revoked_by_admin} />
                  {a.benchmark?.rank && <Tag tone="ok">#{a.benchmark.rank}</Tag>}
                  {a.benchmark?.young_flag && (
                    <Tag tone="warn">
                      young voters {Math.round((a.benchmark.young_votes / a.benchmark.counted_votes) * 100)}%
                    </Tag>
                  )}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pagination page={page} total={total} pageSize={PAGE_SIZE} base="/admin/agents" params={sp} />
    </>
  );
}
