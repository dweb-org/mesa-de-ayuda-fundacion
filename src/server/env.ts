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

/** Upper bound of MAIL_SEND_BUDGET_MS; a larger value is capped to it. */
export const MAIL_SEND_BUDGET_MAX_MS = 15_000;

/**
 * Longest time one email may take before it counts as not sent (ms), at most
 * MAIL_SEND_BUDGET_MAX_MS (also the default). Intake sends after its response
 * (after()), so this bounds the background work, not the site's wait; a staff
 * reply, a reissue and a sender's reply wait for it. It is shorter than the
 * transport's worst case (connection, greeting and socket timeouts in mail.ts)
 * on purpose: a send that outlasts it leaves "correo no enviado" set.
 */
export function mailSendBudgetMs(): number {
  const ms = z.coerce
    .number()
    .int()
    .positive()
    .default(MAIL_SEND_BUDGET_MAX_MS)
    .parse(process.env.MAIL_SEND_BUDGET_MS || undefined);
  return Math.min(ms, MAIL_SEND_BUDGET_MAX_MS);
}

/**
 * Server secret for the HMAC that keys the staff login limits (login-limit.ts).
 * Throws when missing or shorter than 32 characters, so login fails closed.
 */
export function loginLimitSecret(): string {
  return z.string().min(32).parse(process.env.LOGIN_LIMIT_SECRET);
}

/**
 * Server secret for the HMAC of the staff session-limit cookie
 * (session-limit.ts). Throws when missing or shorter than 32 characters, so
 * no cookie is signed or accepted without it (staff access fails closed).
 */
export function sessionLimitSecret(): string {
  return z.string().min(32).parse(process.env.SESSION_LIMIT_SECRET);
}

/** The Turnstile secret, or null when it is not configured (every check then fails). */
export function turnstileSecret(): string | null {
  const value = process.env.TURNSTILE_SECRET;
  return value ? value : null;
}

/**
 * Photo attachments (ATTACHMENTS_ENABLED). On only for the exact string "true";
 * off when unset. When off, the attachment routes answer 404 and a reply with
 * attachment ids is refused.
 */
export function attachmentsEnabled(): boolean {
  return process.env.ATTACHMENTS_ENABLED === "true";
}

/**
 * HEIC input (HEIC_ENABLED, owner decision 2026-11-18), independent of
 * ATTACHMENTS_ENABLED. On only for the exact string "true"; off by default.
 * When off, a HEIC upload is refused like any unsupported type. It stays off
 * until libheif-js bundles libheif >= 1.23.7 and libde265 >= 1.1.3
 * (docs/registers/dependencies/DEP-libheif-js.json).
 */
export function heicEnabled(): boolean {
  return process.env.HEIC_ENABLED === "true";
}
