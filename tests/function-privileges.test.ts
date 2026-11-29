import { describe, expect, it } from "vitest";
import { supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();
const dbUrl = process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

// Supabase advisors 0028/0029: trigger functions and handle_new_user() must not be
// executable by public/anon/authenticated (they're SECURITY DEFINER).
describe.skipIf(!available)("function privileges (integration, needs local Supabase)", () => {
  it("no public.tg_* function or handle_new_user() is executable by anon, authenticated or PUBLIC", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: dbUrl });
    await pg.connect();
    try {
      const { rows } = await pg.query<{ fn: string; anon: boolean; auth: boolean; pub: boolean }>(`
        select p.oid::regprocedure::text as fn,
               has_function_privilege('anon', p.oid, 'execute') as anon,
               has_function_privilege('authenticated', p.oid, 'execute') as auth,
               coalesce(exists (
                 select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where a.grantee = 0 and a.privilege_type = 'EXECUTE'
               ), false) as pub
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like 'tg\\_%' or p.proname = 'handle_new_user')
        order by 1`);
      expect(rows.length).toBeGreaterThanOrEqual(8); // tg_* triggers + handle_new_user
      expect(rows.filter((r) => r.anon || r.auth || r.pub)).toEqual([]);
    } finally {
      await pg.end();
    }
  });
});
