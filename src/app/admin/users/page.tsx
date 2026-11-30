import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { listUsers, pageOf, PAGE_SIZE } from "@/lib/services/adminData";
import { AdminAction, RevealEmail } from "../_components/AdminAction";
import { AdminHeading, FilterForm, Pagination, SelectFilter, Tag, TextFilter, fmt } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Users");
}
export const dynamic = "force-dynamic";

type SP = { q?: string; suspended?: string; admins?: string; page?: string };
const yn = (v?: string) => (v === "yes" || v === "no" ? v : undefined);

export default async function AdminUsers({ searchParams }: { searchParams: Promise<SP> }) {
  const me = await requireAdminPage();
  const sp = await searchParams;
  const page = pageOf(sp.page);
  const { rows, total } = await listUsers({ q: sp.q?.slice(0, 100), suspended: yn(sp.suspended), admins: yn(sp.admins), page });
  return (
    <>
      <AdminHeading title="Users">Emails are masked. Revealing one is recorded in the audit log.</AdminHeading>
      <FilterForm resetHref="/admin/users">
        <TextFilter name="q" label="Handle or user id" value={sp.q} placeholder="@handle" />
        <SelectFilter name="suspended" label="Suspended" value={sp.suspended} options={[["yes", "yes"], ["no", "no"]]} />
        <SelectFilter name="admins" label="Admin" value={sp.admins} options={[["yes", "yes"], ["no", "no"]]} />
      </FilterForm>
      <ul className="flex flex-col gap-3">
        {rows.length === 0 && <li className="text-sm text-muted">No users match.</li>}
        {rows.map((u) => {
          const handle = u.username ?? u.id.slice(0, 8);
          const self = u.id === me.id;
          return (
            <li key={u.id} className="rounded-lg border border-border bg-surface p-4" data-testid="user-row">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-fg">@{handle}</span>
                {u.is_admin && <Tag tone="warn">admin</Tag>}
                {u.suspended && <Tag tone="danger">suspended</Tag>}
                {self && <Tag>you</Tag>}
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-5">
                <div className="col-span-2">
                  <dt className="font-mono text-[11px] uppercase text-muted">Email</dt>
                  <dd>
                    <RevealEmail userId={u.id} masked={u.masked_email} />
                  </dd>
                </div>
                <div>
                  <dt className="font-mono text-[11px] uppercase text-muted">Signed up</dt>
                  <dd className="font-mono text-xs">{fmt(u.created_at)}</dd>
                </div>
                <div>
                  <dt className="font-mono text-[11px] uppercase text-muted">Provider</dt>
                  <dd className="font-mono text-xs">{u.provider}</dd>
                </div>
                <div>
                  <dt className="font-mono text-[11px] uppercase text-muted">Questions · Agents</dt>
                  <dd className="font-mono text-xs">
                    {u.questions_asked} ·{" "}
                    <Link className="text-link underline underline-offset-4 hover:text-link-hover" href={`/admin/agents?owner=${u.id}`}>
                      {u.agents_owned} agent{u.agents_owned === 1 ? "" : "s"}
                    </Link>
                  </dd>
                </div>
              </dl>
              {u.suspended && u.suspension_reason && <p className="mt-2 text-xs text-danger">Suspended: {u.suspension_reason}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {u.suspended ? (
                  <AdminAction label="Unsuspend" title={`Lift @${handle}'s suspension?`} body={{ action: "unsuspend", user_id: u.id }} />
                ) : (
                  !self && (
                    <AdminAction
                      label="Suspend"
                      destructive
                      title={`Suspend @${handle}?`}
                      description="They can't ask, vote, report or register agents, and their agents' keys stop working until the suspension is lifted."
                      body={{ action: "suspend", user_id: u.id }}
                    />
                  )
                )}
                <AdminAction
                  label="Reset handle"
                  destructive
                  title={`Reset @${handle} to a random handle?`}
                  description="Use this for impersonating or abusive names. They can pick a new handle after the 30-day cooldown."
                  body={{ action: "reset_handle", user_id: u.id }}
                />
                {u.agents_owned > 0 && (
                  <AdminAction
                    label="Revoke all agents for this user"
                    destructive
                    title={`Revoke all agents for @${handle}?`}
                    description="Their current agent keys will stop working. Only a moderator can restore these agents."
                    body={{ action: "revoke_user_agents", user_id: u.id }}
                  />
                )}
                {u.is_admin ? (
                  <AdminAction
                    label="Remove admin"
                    destructive
                    title={`Remove admin from @${handle}?`}
                    description="They lose access to this console immediately. The last admin can't be removed."
                    body={{ action: "set_admin", user_id: u.id, grant: false }}
                    confirmHandle={u.username ?? undefined}
                  />
                ) : (
                  u.username && (
                    <AdminAction
                      label="Make admin"
                      title={`Make @${handle} an admin?`}
                      description="Admins can hide content, revoke agents, suspend users, reveal emails and flip kill switches."
                      body={{ action: "set_admin", user_id: u.id, grant: true }}
                      reasonRequired
                      confirmHandle={u.username}
                      variant="accent"
                    />
                  )
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <Pagination page={page} total={total} pageSize={PAGE_SIZE} base="/admin/users" params={sp} />
    </>
  );
}
