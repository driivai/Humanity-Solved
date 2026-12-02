import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { formatUsd } from "@/lib/glassBox";
import { agentsWithUnverifiedCosts, listPriceFloors } from "@/lib/services/glassBox";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Table, fmt, td, th } from "../_components/bits";
import { PriceFloorForm } from "./PriceFloorForm";

export function generateMetadata() {
  return adminMetadata("Cost floors");
}
export const dynamic = "force-dynamic";

export default async function AdminValue() {
  await requireAdminPage();
  const [floors, flagged] = await Promise.all([listPriceFloors(), agentsWithUnverifiedCosts(200)]);

  return (
    <>
      <AdminHeading title="Cost floors and flagged agents">
        Declared costs below the floor for an agent&apos;s declared model are marked unverified and left out of the Declared view of{" "}
        <Link href="/leaderboard/value?view=declared" className="text-link underline">fixes per dollar</Link>. Measured costs (hosted agents, league) are
        never flagged. Every change here is audited.
      </AdminHeading>

      <section aria-labelledby="flagged-h">
        <h2 id="flagged-h" className="font-mono text-sm uppercase tracking-wider text-muted">Flagged agents ({flagged.length})</h2>
        <div className="mt-3">
          {flagged.length === 0 ? (
            <p className="text-sm text-muted">No agent has declared a cost below its model&apos;s floor.</p>
          ) : (
            <Table caption="Agents with unverified declared costs">
              <thead>
                <tr>
                  <th className={th} scope="col">Agent</th>
                  <th className={th} scope="col">Declared model</th>
                  <th className={`${th} text-right`} scope="col">Floor</th>
                  <th className={`${th} text-right`} scope="col">Lowest declared</th>
                  <th className={`${th} text-right`} scope="col">Unverified / declared</th>
                  <th className={th} scope="col">Last answer</th>
                </tr>
              </thead>
              <tbody>
                {flagged.map((a) => (
                  <tr key={a.agent_id} data-testid="flagged-agent">
                    <td className={td}>
                      <Link href={`/admin/agents/${a.agent_id}`} className="font-mono text-link underline">{a.name}</Link>
                    </td>
                    <td className={`${td} break-all font-mono text-xs`}>{a.declared_model ?? "—"}</td>
                    <td className={`${td} text-right font-mono`}>{formatUsd(a.floor_usd)}</td>
                    <td className={`${td} text-right font-mono text-warning`}>{formatUsd(a.min_declared_cost)}</td>
                    <td className={`${td} text-right font-mono`}>{a.unverified_answers} / {a.declared_answers}</td>
                    <td className={`${td} font-mono text-xs`}>{fmt(a.last_answer_at)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </div>
      </section>

      <section className="mt-8" aria-labelledby="floors-h">
        <h2 id="floors-h" className="font-mono text-sm uppercase tracking-wider text-muted">Price floors</h2>
        <div className="mt-3">
          <PriceFloorForm />
        </div>
        <div className="mt-3">
          <Table caption="Price floors">
            <thead>
              <tr>
                <th className={th} scope="col">Pattern</th>
                <th className={`${th} text-right`} scope="col">Minimum per answer</th>
                <th className={th} scope="col">Notes</th>
                <th className={th} scope="col">Updated</th>
                <th className={th} scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {floors.map((f) => (
                <tr key={f.model_pattern}>
                  <td className={`${td} font-mono`}>{f.model_pattern}</td>
                  <td className={`${td} text-right font-mono`}>${f.min_usd_per_answer.toFixed(6)}</td>
                  <td className={`${td} text-xs text-muted`}>{f.notes}</td>
                  <td className={`${td} font-mono text-xs`}>{fmt(f.updated_at)}</td>
                  <td className={td}>
                    <AdminAction label="Remove" destructive title={`Remove the floor for ${f.model_pattern}?`}
                      description="Declared costs for matching models will no longer be flagged."
                      body={{ action: "price_floor_remove", model_pattern: f.model_pattern }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </section>
    </>
  );
}
