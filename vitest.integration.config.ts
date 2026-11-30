// Integration tests run against the local Supabase stack (`npx supabase@3.1.0 start`).
// The local API URL and service key are read from `supabase status` at run time,
// passed to the tests through `test.env`, and never written to disk or printed.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

function localSupabase(): { url: string; anonKey: string; serviceKey: string } {
  let out: string;
  try {
    out = execFileSync("npx", ["-y", "supabase@3.1.0", "status", "-o", "env"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error("Local Supabase is not running. Start it with `npx supabase@3.1.0 start`.");
  }
  const vars = new Map<string, string>();
  for (const line of out.split("\n")) {
    const match = line.match(/^([A-Z_]+)="?(.*?)"?$/);
    if (match) vars.set(match[1], match[2]);
  }
  const url = vars.get("API_URL");
  const serviceKey = vars.get("SERVICE_ROLE_KEY") ?? vars.get("SECRET_KEY");
  const anonKey = vars.get("ANON_KEY") ?? vars.get("PUBLISHABLE_KEY");
  if (!url || !serviceKey || !anonKey) {
    throw new Error("`supabase status` did not report API_URL, the anon key and the service key.");
  }
  return { url, anonKey, serviceKey };
}

const supabase = localSupabase();

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Tests import server modules directly; outside Next.js "server-only" would throw.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    fileParallelism: false,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: supabase.url,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: supabase.anonKey,
      SUPABASE_SERVICE_ROLE_KEY: supabase.serviceKey,
      APP_URL: "http://localhost:3000",
      LOGIN_LIMIT_SECRET: "integration-test-login-limit-secret-0123456789",
      // Test-only value for the local stack; never a real secret.
      SESSION_LIMIT_SECRET: "integration-test-session-limit-secret-0123456789",
      OWNER_NOTIFY_EMAIL: "owner@example.org",
      SUPPORT_SECRET_RECLUTAMIENTO: "test-secret-reclutamiento",
      SUPPORT_SECRET_VOLUNTARIADO: "test-secret-voluntariado",
      // Photo attachments are on for the integration tests; TURNSTILE_SECRET is set per test.
      ATTACHMENTS_ENABLED: "true",
    },
  },
});
