import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { publicEnv } from "@/lib/env";

/** Supabase client bound to the current user's session cookies (RLS applies). */
export async function serverClient() {
  const cookieStore = await cookies();
  return createServerClient(publicEnv.supabaseUrl, publicEnv.supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component: cookies are read-only there. Middleware refreshes sessions.
        }
      },
    },
  });
}

export async function currentUser() {
  if (!publicEnv.supabaseUrl || !publicEnv.supabaseAnonKey) return null;
  const supabase = await serverClient();
  const { data } = await supabase.auth.getUser();
  return data.user ?? null;
}
