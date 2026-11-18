import "server-only";
// The service-role Supabase client. SUPABASE_SERVICE_ROLE_KEY is read here and
// nowhere else (K060 CHK-SERVICE-KEY-CLIENT); only src/server imports this.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const AdminEnv = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

let client: SupabaseClient | undefined;

export function getSupabaseAdmin(): SupabaseClient {
  if (!client) {
    const env = AdminEnv.parse(process.env);
    client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return client;
}
