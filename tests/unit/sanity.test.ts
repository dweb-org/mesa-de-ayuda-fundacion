import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REQUIRED_ENV = [
  "APP_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPPORT_SECRET_RECLUTAMIENTO",
  "SUPPORT_SECRET_VOLUNTARIADO",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASS",
  "MAIL_FROM",
  "OWNER_NOTIFY_EMAIL",
  "CRON_SECRET",
  "TURNSTILE_SECRET",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
];

describe(".env.example", () => {
  const text = readFileSync(join(process.cwd(), ".env.example"), "utf8");
  const names = new Set(
    text
      .split("\n")
      .filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line))
      .map((line) => line.split("=")[0]),
  );

  it.each(REQUIRED_ENV)("lists %s", (name) => {
    expect(names.has(name)).toBe(true);
  });

  it("holds no values", () => {
    const withValue = text
      .split("\n")
      .filter((line) => /^[A-Z][A-Z0-9_]*=.+/.test(line))
      // APP_URL is a non-secret local default
      .filter((line) => !line.startsWith("APP_URL="));
    expect(withValue).toEqual([]);
  });
});
