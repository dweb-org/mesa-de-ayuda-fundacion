import "server-only";
// Environment variables for server code, parsed with zod when first needed
// (not at import, so `next build` runs without them). The service key is read
// only in supabase-admin.ts.
import { z } from "zod";

const Mail = z.object({
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().positive(),
  SMTP_USER: z.string().min(1),
  SMTP_PASS: z.string().min(1),
  MAIL_FROM: z.string().min(1),
});

export type MailEnv = z.infer<typeof Mail>;

export function mailEnv(): MailEnv {
  return Mail.parse(process.env);
}

export function appUrl(): string {
  return z.url().parse(process.env.APP_URL).replace(/\/+$/, "");
}

export function ownerNotifyAddress(): string {
  return z.email().parse(process.env.OWNER_NOTIFY_EMAIL);
}

const SECRET_NAMES = {
  reclutamiento: "SUPPORT_SECRET_RECLUTAMIENTO",
  voluntariado: "SUPPORT_SECRET_VOLUNTARIADO",
} as const;

/** The signing secret of a source, or null when it is not configured. */
export function signingSecret(source: keyof typeof SECRET_NAMES): string | null {
  const value = process.env[SECRET_NAMES[source]];
  return value ? value : null;
}

/**
 * Longest time intake waits for each email before answering (ms). The default
 * covers the transport's connection and greeting timeouts; the ticket stays
 * marked until the sender's email is confirmed sent.
 */
export function mailSendBudgetMs(): number {
  return z.coerce.number().int().positive().default(20_000).parse(process.env.MAIL_SEND_BUDGET_MS || undefined);
}

/** The Turnstile secret, or null when it is not configured (every check then fails). */
export function turnstileSecret(): string | null {
  const value = process.env.TURNSTILE_SECRET;
  return value ? value : null;
}
