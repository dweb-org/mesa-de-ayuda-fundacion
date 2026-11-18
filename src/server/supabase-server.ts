import "server-only";
// The caller's own Supabase session, read from and written to the request's
// cookies (@supabase/ssr). Reads through it go through RLS; it never holds the
// service key.
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { SESSION_COOKIE_OPTIONS, supabasePublicEnv } from "./supabase-config";

/** The session client for a Server Component, Server Action or Route Handler. */
export async function getSupabaseSession(): Promise<SupabaseClient> {
  // Session data is per request: never part of a prerender (SEC-NEXT-006), and
  // the auth client reads the clock.
  await connection();
  const store = await cookies();
  const { url, anonKey } = supabasePublicEnv();
  return createServerClient(url, anonKey, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Server Components cannot set cookies; the proxy refreshes the session.
        }
      },
    },
  });
}
