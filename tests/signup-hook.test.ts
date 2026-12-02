import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { isBundledDisposableDomain } from "@/lib/disposableDomains";
import { bundledDomains, seedSql } from "../scripts/gen-disposable-domains-sql.mjs";
import { admin, anon, cleanup, signedInUser, supabaseAvailable } from "./helpers";

const MIGRATION = "supabase/migrations/20261201000020_agent_connect.sql";
const domains = bundledDomains() as string[];

describe("sign-up hook: the SQL seed can't drift from the app's disposable-domain list", () => {
  it("the generator reads the same list the app uses", () => {
    expect(domains.length).toBeGreaterThan(300);
    expect(new Set(domains).size).toBe(domains.length);
    for (const d of domains) expect(isBundledDisposableDomain(d), d).toBe(true);
    expect(isBundledDisposableDomain("example.org")).toBe(false);
  });

  it("some migration carries exactly the current generated seed (add a new migration after changing the list)", () => {
    const expected = seedSql() as string;
    const dir = "supabase/migrations";
    const seeds = fs
      .readdirSync(dir)
      .sort()
      .map((f) => /-- BEGIN GENERATED disposable_email_domains\n([\s\S]*?)\n-- END GENERATED disposable_email_domains/.exec(fs.readFileSync(`${dir}/${f}`, "utf8"))?.[1])
      .filter((x): x is string => !!x);
    expect(seeds.length).toBeGreaterThan(0);
    // The newest generated block is the list in force.
    expect(seeds[seeds.length - 1]).toBe(expected);
  });

  it("the hook is enabled in the local stack config and documented for production", () => {
    const config = fs.readFileSync("supabase/config.jsonc", "utf8");
    expect(config).toMatch(/^\s*"before_user_created": \{\s*"enabled": true,\s*"uri": "pg-functions:\/\/postgres\/public\/hook_before_user_created"/m);
    const deploy = fs.readFileSync("docs/deploy.md", "utf8");
    for (const needle of ["Before User Created", "hook_before_user_created", "Hooks"]) expect(deploy, needle).toContain(needle);
    expect(fs.readFileSync(MIGRATION, "utf8")).toContain("grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;");
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("sign-up hook (integration, needs local Supabase)", async () => {
  const { Client } = await import("pg");
  const { clearSettingsCache } = await import("@/lib/services/siteSettings");
  const blocked = `t-${randomUUID().slice(0, 8)}.example.net`;
  const created: string[] = [];

  const setReadOnly = async (value: boolean) => {
    await admin().from("site_settings").update({ value }).eq("key", "read_only_mode");
    clearSettingsCache();
  };
  afterEach(() => setReadOnly(false));
  afterAll(async () => {
    await admin().from("blocked_email_domains").delete().eq("domain", blocked);
    for (const id of created) await admin().auth.admin.deleteUser(id);
    await cleanup();
  });

  async function asRole<T>(role: string, run: (q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>): Promise<T> {
    // The local stack's superuser: unlike "postgres", it may switch to the Auth role.
    const url = new URL(process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres");
    url.username = "supabase_admin";
    const pg = new Client({ connectionString: url.toString() });
    await pg.connect();
    try {
      await pg.query(`set role ${role}`);
      return await run((sql, params) => pg.query(sql, params));
    } finally {
      await pg.end();
    }
  }
  const hook = (email: string | null) =>
    asRole("supabase_auth_admin", async (q) => (await q("select public.hook_before_user_created($1::jsonb) as r", [JSON.stringify({ metadata: { name: "before-user-created" }, user: { email } })])).rows[0]!.r as { error?: { http_code: number; message: string } });

  it("the database table matches the app list exactly", async () => {
    const { data, error } = await admin().from("disposable_email_domains").select("domain").limit(5000);
    expect(error).toBeNull();
    expect((data ?? []).map((r) => r.domain as string).sort()).toEqual([...domains].sort());
  });

  it("allows ordinary addresses and rejects disposable and console-blocked domains, by whole-label suffix", async () => {
    await admin().from("blocked_email_domains").insert({ domain: blocked });
    for (const ok of ["ada@example.org", "ada@gmail.com", "ada@not-mailinator.com", "ada@mailinator.com.example.org", `ada@x${blocked}`, null, ""]) {
      expect(await hook(ok), String(ok)).toEqual({});
    }
    for (const bad of ["ada@mailinator.com", "ADA@Sub.MAILINATOR.com", "ada@a.b.yopmail.com", `ada@${blocked}`, `ada@mail.${blocked}`]) {
      const r = await hook(bad);
      expect(r.error, bad).toEqual({ http_code: 422, message: "Please use a permanent email address to sign in." });
    }
  });

  it("rejects every new account while the site is read-only", async () => {
    await setReadOnly(true);
    expect((await hook("ada@example.org")).error).toMatchObject({ http_code: 503 });
    await setReadOnly(false);
    expect(await hook("ada@example.org")).toEqual({});
  });

  it("only the Auth role can run it: browser roles and the service role are denied", async () => {
    const { client } = await signedInUser();
    const event = { user: { email: "ada@example.org" } };
    for (const [who, c] of [["anon", anon()], ["authenticated", client], ["service_role", admin()]] as const) {
      expect((await c.rpc("hook_before_user_created", { event })).error, who).not.toBeNull();
    }
    for (const role of ["anon", "authenticated", "service_role"]) {
      await expect(asRole(role, (q) => q("select public.hook_before_user_created('{}'::jsonb)")), role).rejects.toThrow(/permission denied/);
    }
    // The domain mirror is not readable by browser roles either.
    expect((await anon().from("disposable_email_domains").select("domain").limit(1)).error).not.toBeNull();
    expect((await client.from("disposable_email_domains").select("domain").limit(1)).error).not.toBeNull();
    // And the Auth role needs nothing but the function: it can't read the tables behind it.
    await expect(asRole("supabase_auth_admin", (q) => q("select * from public.blocked_email_domains limit 1"))).rejects.toThrow(/permission denied/);
  });

  it("Supabase Auth enforces it on real sign-ups, whatever the method", async () => {
    const otp = (email: string) => anon().auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    const disposable = await otp(`t-${randomUUID().slice(0, 8)}@mailinator.com`);
    expect(disposable.error?.message).toMatch(/permanent email address/);
    expect(disposable.error?.status).toBe(422);

    const viaSubdomain = await otp(`t-${randomUUID().slice(0, 8)}@sub.yopmail.com`);
    expect(viaSubdomain.error?.message).toMatch(/permanent email address/);

    await setReadOnly(true);
    const pausedEmail = `t-${randomUUID()}@example.org`;
    const paused = await otp(pausedEmail);
    expect(paused.error?.message).toMatch(/read-only mode/);
    await setReadOnly(false);

    // None of the rejected sign-ups left a user behind.
    const { data: list } = await admin().auth.admin.listUsers({ page: 1, perPage: 1000 });
    const emails = new Set(list.users.map((u) => u.email));
    expect(emails.has(pausedEmail)).toBe(false);
    expect([...emails].some((e) => /@(mailinator\.com|sub\.yopmail\.com)$/.test(e ?? ""))).toBe(false);

    // The service-role admin API is not a sign-up: Supabase Auth doesn't run the hook for it
    // (it is how operators and these tests create accounts). Nothing in the app exposes it.
    const fine = await admin().auth.admin.createUser({ email: `t-${randomUUID()}@example.org`, email_confirm: true });
    expect(fine.error).toBeNull();
    created.push(fine.data.user!.id);
  });

  it("existing users can still sign in while the site is read-only", async () => {
    const email = `t-${randomUUID()}@example.org`;
    const password = `pw-${randomUUID()}`;
    const { data } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
    created.push(data.user!.id);
    await setReadOnly(true);
    const signIn = await anon().auth.signInWithPassword({ email, password });
    expect(signIn.error).toBeNull();
    expect(signIn.data.user?.id).toBe(data.user!.id);
  });
});
