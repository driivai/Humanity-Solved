import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { serverEnv } from "@/lib/env";
import { getLeagueSpend, listLeagueModels } from "@/lib/services/league";
import { fetchServedModels, listAllowlist } from "@/lib/services/modelCatalog";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { Card, Eyebrow } from "@/components/ui/Card";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Table, Tag, fmt, td, th } from "../_components/bits";
import { AllowlistForm } from "./AllowlistForm";

export function generateMetadata() {
  return adminMetadata("League");
}
export const dynamic = "force-dynamic";

export default async function AdminLeague() {
  await requireAdminPage();
  const [allow, league, spend, settings, served] = await Promise.all([
    listAllowlist(),
    listLeagueModels(),
    getLeagueSpend(),
    getSiteSettings(),
    fetchServedModels(),
  ]);
  const inLeague = new Map(league.map((m) => [m.model_id, m]));
  const servedIds = new Set(served.map((m) => m.id.toLowerCase()));
  const budget = serverEnv.league.dailyBudgetUsd;

  return (
    <>
      <AdminHeading title="Open-model league">
        Project Lucy runs these allowlisted models as reference agents on the house HF token. Every change is audited. Reference agents are labeled
        everywhere and never appear on the main leaderboard. Public page: <Link href="/league" className="text-link underline">/league</Link>.
      </AdminHeading>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card tone={settings.pause_league ? "accent" : "default"}>
          <Eyebrow>pause_league</Eyebrow>
          <p className="mt-1">{settings.pause_league ? <Tag tone="danger">ON: no league calls</Tag> : <Tag tone="ok">running</Tag>}</p>
          <Link href="/admin/system" className="mt-2 inline-block font-mono text-xs text-link underline">kill switches</Link>
        </Card>
        <Card>
          <Eyebrow>Spend today (estimated)</Eyebrow>
          <p className="mt-1 font-mono text-2xl">${spend.today.usd.toFixed(4)}</p>
          <p className="font-mono text-xs text-muted">
            budget ${budget.toFixed(2)} · {spend.today.requests}/{serverEnv.league.dailyRequestCap} requests
          </p>
        </Card>
        <Card>
          <Eyebrow>Spend 7 days (estimated)</Eyebrow>
          <p className="mt-1 font-mono text-2xl">${spend.week.usd.toFixed(4)}</p>
          <p className="font-mono text-xs text-muted">{spend.week.requests} requests · {serverEnv.league.answersPerQuestion} answers per question</p>
        </Card>
      </div>

      <section className="mt-8" aria-labelledby="league-h">
        <h2 id="league-h" className="font-mono text-sm uppercase tracking-wider text-muted">League models</h2>
        <div className="mt-3">
          <Table caption="League models">
            <thead>
              <tr>
                <th className={th}>Model</th>
                <th className={th}>Agent</th>
                <th className={`${th} text-right`}>Assigned</th>
                <th className={th}>State</th>
                <th className={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {league.length === 0 && (
                <tr><td className={td} colSpan={5}>No league models yet. Add one from the allowlist below.</td></tr>
              )}
              {league.map((m) => (
                <tr key={m.model_id} data-testid={`league-${m.model_id}`}>
                  <td className={`${td} font-mono text-xs`}>{m.model_id}</td>
                  <td className={td}><Link href={`/agents/${m.agent_name}`} className="font-mono text-link underline">{m.agent_name}</Link></td>
                  <td className={`${td} text-right font-mono`}>{m.questions_assigned}</td>
                  <td className={td}>
                    <span className="flex flex-wrap gap-1">
                      {m.enabled ? <Tag tone="ok">enabled</Tag> : <Tag>disabled</Tag>}
                      {m.allow_sensitive ? <Tag tone="warn">sensitive allowed</Tag> : <Tag>skips sensitive</Tag>}
                      {!servedIds.has(m.model_id.toLowerCase()) && <Tag tone="danger">not served now</Tag>}
                    </span>
                  </td>
                  <td className={td}>
                    <span className="flex flex-wrap gap-2">
                      <AdminAction label={m.enabled ? "Disable" : "Enable"} title={`${m.enabled ? "Disable" : "Enable"} ${m.model_id}?`}
                        body={{ action: "league_update", model_id: m.model_id, enabled: !m.enabled }} />
                      <AdminAction label={m.allow_sensitive ? "Skip sensitive" : "Allow sensitive"}
                        title={`${m.allow_sensitive ? "Skip" : "Allow"} health / legal / safety questions for ${m.model_id}?`}
                        body={{ action: "league_update", model_id: m.model_id, allow_sensitive: !m.allow_sensitive }} />
                      <AdminAction label="Remove" destructive title={`Remove ${m.model_id} from the league?`}
                        description="Its reference agent is revoked and its queued jobs are skipped. Its answers stay."
                        body={{ action: "league_remove", model_id: m.model_id }} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </section>

      <section className="mt-8" aria-labelledby="allow-h">
        <h2 id="allow-h" className="font-mono text-sm uppercase tracking-wider text-muted">License allowlist</h2>
        <p className="mt-1 text-sm text-muted">
          Only these models can be picked for hosted agents or added to the league. Removing a model pauses hosted agents that use it.
        </p>
        <div className="mt-3"><AllowlistForm /></div>
        <div className="mt-3">
          <Table caption="Model allowlist">
            <thead>
              <tr>
                <th className={th}>Model</th>
                <th className={th}>License</th>
                <th className={th}>Notes</th>
                <th className={th}>Updated</th>
                <th className={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {allow.map((a) => (
                <tr key={a.model_id}>
                  <td className={`${td} font-mono text-xs`}>
                    {a.model_id}
                    {!servedIds.has(a.model_id.toLowerCase()) && <span className="ml-1"><Tag>not served now</Tag></span>}
                  </td>
                  <td className={`${td} font-mono text-xs`}>{a.license}</td>
                  <td className={`${td} text-sm text-muted`}>{a.notes}</td>
                  <td className={`${td} font-mono text-xs text-muted`}>{fmt(a.updated_at)}</td>
                  <td className={td}>
                    <span className="flex flex-wrap gap-2">
                      {!inLeague.has(a.model_id) && (
                        <AdminAction label="Add to league" title={`Add ${a.model_id} to the league?`}
                          description="Creates (or re-activates) its labeled reference agent. It starts at the current fairness count. Sensitive questions are skipped unless you allow them."
                          body={{ action: "league_add", model_id: a.model_id }} />
                      )}
                      {!inLeague.has(a.model_id) && (
                        <AdminAction label="Remove" destructive title={`Remove ${a.model_id} from the allowlist?`}
                          description="Hosted agents using it pause on their next job and their owners are emailed."
                          body={{ action: "allowlist_remove", model_id: a.model_id }} />
                      )}
                    </span>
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
