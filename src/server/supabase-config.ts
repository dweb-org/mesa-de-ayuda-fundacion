import "server-only";
// Public Supabase settings and the session cookie attributes, shared by the
// session client and the proxy. Cookies are SameSite=Lax and httpOnly
// (SEC-NEXT-002): no browser code reads the session.
import type { CookieOptionsWithName } from "@supabase/ssr";
import { z } from "zod";

const PublicEnv = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
});

export function supabasePublicEnv(): { url: string; anonKey: string } {
  const env = PublicEnv.parse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  return { url: env.NEXT_PUBLIC_SUPABASE_URL, anonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY };
}

export const SESSION_COOKIE_OPTIONS: CookieOptionsWithName = {
  sameSite: "lax",
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};
