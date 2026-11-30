import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { getSystemInfo } from "@/lib/services/adminData";
import { SETTING_KEYS, SETTING_META } from "@/lib/services/siteSettings";
import { Card, Eyebrow } from "@/components/ui/Card";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Table, Tag, fmt, td, th } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("System");
}
export const dynamic = "force-dynamic";

export default async function AdminSystem() {
  await requireAdminPage();
  const s = await getSystemInfo();
  const updated = new Map(s.settingRows.map((r) => [r.key, r]));
  return (
    <>
      <AdminHeading title="System">Kill switches take effect within a few seconds. Every change is audited.</AdminHeading>
      <section aria-labelledby="ks-h">
        <h2 id="ks-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Kill switches
        </h2>
        <ul className="mt-3 grid gap-3 lg:grid-cols-2">
          {SETTING_KEYS.map((k) => {
            const on = s.settings[k];
            const meta = SETTING_META[k];
            return (
              <Card as="li" key={k} tone={on ? "accent" : "default"} data-testid={`setting-${k}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-mono text-sm font-semibold">{k}</p>
                  {on ? <Tag tone="danger">ON</Tag> : <Tag>off</Tag>}
                </div>
                <p className="mt-1 text-sm text-muted">{meta.description}</p>
                <p className="mt-1 font-mono text-[11px] text-subtle">last changed {fmt(updated.get(k)?.updated_at)}</p>
                <div className="mt-3">
                  {on ? (
                    <AdminAction
                      label={`Turn off ${meta.label.toLowerCase()}`}
                      title={`Turn off ${k}?`}
                      body={{ action: "set_setting", key: k, value: false }}
                      reasonRequired
                    />
                  ) : (
                    <AdminAction
                      label={`Turn on ${meta.label.toLowerCase()}`}
                      destructive
                      title={`Turn on ${k}?`}
                      description={meta.description}
                      body={{ action: "set_setting", key: k, value: true }}
                    />
                  )}
                </div>
              </Card>
            );
          })}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="int-h">
        <h2 id="int-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Integrations (configured yes/no, never values)
        </h2>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {s.integrations.map((i) => (
            <li key={i.label} className="flex items-center justify-between rounded-md border border-border bg-surface px-3 py-2 text-sm">
              {i.label} {i.configured ? <Tag tone="ok">yes</Tag> : <Tag>no</Tag>}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="mirror-h">
        <h2 id="mirror-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          GitHub mirror queue
        </h2>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(
            [
              ["Pending", s.mirror.pending],
              ["Due now", s.mirror.due],
              ["Retrying", s.mirror.failing],
              ["Done", s.mirror.done],
            ] as const
          ).map(([l, v]) => (
            <Card key={l} padded={false} className="p-3">
              <Eyebrow>{l}</Eyebrow>
              <p className="font-mono text-xl">{v}</p>
            </Card>
          ))}
        </div>
      </section>

      <section className="mt-8" aria-labelledby="th-h">
        <h2 id="th-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Limits and thresholds in effect (read-only, from env)
        </h2>
        <div className="mt-3">
          <Table caption="Limits and thresholds">
            <thead>
              <tr>
                <th className={th}>Setting</th>
                <th className={`${th} text-right`}>Value</th>
                <th className={th}>Env var</th>
              </tr>
            </thead>
            <tbody>
              {s.thresholds.map((t) => (
                <tr key={t.label}>
                  <td className={td}>{t.label}</td>
                  <td className={`${td} text-right font-mono`}>{t.value}</td>
                  <td className={`${td} font-mono text-xs text-muted`}>{t.env}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </section>
    </>
  );
}
