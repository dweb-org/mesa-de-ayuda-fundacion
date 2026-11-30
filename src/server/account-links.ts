import "server-only";
// Staff account links (spec §5.4 and §5.5, TASK-021): invite and password
// reset emails sent by soporte, the "forgot password" target check and its
// limits, and who may set a password now.
//   - Links point to soporte: ${APP_URL}/cuenta/enlace#t=<hashed_token>&tipo=…
//     The token travels in the fragment (never in a server log as part of a
//     URL) and is used only by the page's "Continuar" POST (account-actions.ts).
//     Supabase makes the token (service role generateLink, which sends no
//     email); it works once and expires with the email OTP expiry (one hour).
//   - "Forgot password" mails a recovery link only to an active member with a
//     verified factor that counts (the in-window predicate of
//     staff_member_status()); anyone else gets no email, so email access
//     alone never leads to setting up an authenticator.
//   - Limits: every request per email+IP, per IP and per email (R28), keys HMAC-SHA256 under
//     LOGIN_LIMIT_SECRET (never the raw email or IP).
// No token, email or password is logged.
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { appUrl, loginLimitSecret, mailSendBudgetMs } from "./env";
import { safeErrorCode } from "./log-codes";
import { sendMail } from "./mail";
import { withinBudget } from "./mail-budget";
import { inviteEmail, passwordResetEmail } from "./mail-templates";
import { LOGIN_PENDING_MAX_AGE_SECONDS, readCodeStepProof, signInStep } from "./mfa-limit";
import { staffCaller } from "./staff";
import { getSupabaseAdmin } from "./supabase-admin";

export type AccountLinkType = "invite" | "recovery";

/** generateLink refused: the email already has an account (invite only), or anything else. */
export class AccountLinkError extends Error {
  constructor(readonly reason: "email_exists" | "failed") {
    super(`account link not generated: ${reason}`);
    this.name = "AccountLinkError";
  }
}

/** The link the email carries: the hashed token and its type in the fragment. */
export function accountLink(type: AccountLinkType, hashedToken: string): string {
  return `${appUrl()}/cuenta/enlace#t=${encodeURIComponent(hashedToken)}&tipo=${type}`;
}

/**
 * Generates a one-time link with the service role and emails it. `invite`
 * creates the Auth user (an email that already has an account throws
 * AccountLinkError "email_exists"); `recovery` needs an existing user. A new
 * link replaces the person's earlier link of the same kind. `mailed` is false
 * when the email could not be sent within the budget (the link is still
 * valid; the caller may resend). Throws AccountLinkError when no link was made.
 */
export async function sendAccountLink(
  type: AccountLinkType,
  email: string,
  name: string,
): Promise<{ userId: string; mailed: boolean }> {
  const { data, error } = await getSupabaseAdmin().auth.admin.generateLink({ type, email });
  const token = data?.properties?.hashed_token;
  if (error || !data?.user || !token) {
    if (error?.code === "email_exists") throw new AccountLinkError("email_exists");
    console.error(`account: ${type} link not generated [${error?.status ?? "unknown"}]`);
    throw new AccountLinkError("failed");
  }
  const link = accountLink(type, token);
  let mailed = false;
  try {
    const mail = type === "invite" ? inviteEmail(name, link) : passwordResetEmail(link);
    await withinBudget(mailSendBudgetMs(), () => sendMail(email, mail.subject, mail.text, mail.html));
    mailed = true;
  } catch {
    console.error(`account: ${type} mail not sent`);
  }
  return { userId: data.user.id, mailed };
}

/** "Forgot password" limits: every request counts (spec §5.5). */
export const RESET_LIMITS = {
  perEmailIp: { limit: 5, windowSeconds: 900 },
  perIp: { limit: 20, windowSeconds: 900 },
  // From any IP (ruling R28): caps the reset emails one address can be sent.
  perEmail: { limit: 3, windowSeconds: 3600 },
} as const;

/** The reset limit keys for one request (email trimmed and lowercased). Throws without LOGIN_LIMIT_SECRET. */
export function resetLimitKeys(email: string, ip: string): { emailIp: string; ip: string; email: string } {
  const secret = loginLimitSecret();
  const hmac = (value: string) => createHmac("sha256", secret).update(value).digest("hex");
  const mail = email.trim().toLowerCase();
  return {
    ip: `login:reset-ip:${hmac(`reset-ip:${ip}`)}`,
    emailIp: `login:reset-emailip:${hmac(`reset-emailip:${mail}\n${ip}`)}`,
    email: `login:reset-email:${hmac(`reset-email:${mail}`)}`,
  };
}

const WINDOW_MS = 72 * 3600 * 1000;

/**
 * The stored address of the account when `email` belongs to an active staff
 * member with a verified factor
 * that counts (set up inside the 72-hour window ending at mfa_setup_until,
 * as staff_member_status() and is_staff() count it). Reads every active
 * member's user (the team is small), so the work does not depend on whether
 * the email exists. Throws on a lookup error (the caller sends nothing).
 */
export async function resetTarget(email: string): Promise<string | null> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.from("staff").select("user_id, mfa_setup_until").is("removed_at", null);
  if (error) throw new Error(`staff lookup failed: ${error.code}`);
  const wanted = email.trim().toLowerCase();
  const rows = (data ?? []) as { user_id: string; mfa_setup_until: string | null }[];
  const users = await Promise.all(rows.map((r) => admin.auth.admin.getUserById(r.user_id)));
  const index = users.findIndex((u) => !u.error && u.data.user?.email?.toLowerCase() === wanted);
  const stored = index === -1 ? undefined : users[index].data.user?.email;
  if (!stored) return null;
  const until = rows[index].mfa_setup_until === null ? NaN : Date.parse(rows[index].mfa_setup_until as string);
  if (!Number.isFinite(until)) return null;
  const { data: factors, error: factorError } = await admin.auth.admin.mfa.listFactors({ userId: rows[index].user_id });
  if (factorError) throw new Error("staff lookup failed: factors");
  const counted = factors.factors.some((f) => {
    const created = Date.parse(f.created_at);
    return f.status === "verified" && created <= until && created >= until - WINDOW_MS;
  });
  return counted ? stored : null;
}

/**
 * Sends a recovery link when `email` is a reset target; otherwise nothing.
 * Runs after the response (after()), so its timing is not observable. Never
 * throws and never logs the email.
 */
export async function sendResetIfMember(email: string): Promise<void> {
  try {
    const to = await resetTarget(email);
    if (to) await sendAccountLink("recovery", to, "");
  } catch (error) {
    console.error(`account: reset not sent [${safeErrorCode(error)}]`);
  }
}

/**
 * Who may set a password in this browser now (ruling R27):
 *   - "recovery": active staff at aal2 within the session limits (staffCaller),
 *     whose two-factor code was entered in the last 10 minutes (the reset
 *     link's code step, verifyCode with siguiente=contrasena);
 *   - "invite": an active member with no factor that counts, setup window
 *     open, holding the code-step proof of a redeemed email link (keys null);
 *   - "code": any other member at aal1 holding a code-step proof, who must
 *     take the two-factor step first; "stale": staff at aal2 whose code is
 *     older than that;
 *   - null: anyone else (the caller signs the session out).
 * Fails closed.
 */
export async function passwordAccess(session: SupabaseClient): Promise<"recovery" | "invite" | "code" | "stale" | null> {
  if (await staffCaller(session)) {
    const { data, error } = await session.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error || data?.currentLevel !== "aal2") return "stale";
    const since = Math.floor(Date.now() / 1000) - LOGIN_PENDING_MAX_AGE_SECONDS;
    const fresh = data.currentAuthenticationMethods.some(
      (m) => typeof m === "object" && m.method === "totp" && m.timestamp >= since,
    );
    return fresh ? "recovery" : "stale";
  }
  const step = await signInStep(session);
  if (!step) return null;
  const proof = await readCodeStepProof(step.userId);
  if (!proof) return null;
  // Only an email link's proof (keys null) lets an invited person set a password at aal1.
  return step.step === "setup" && proof.keys === null ? "invite" : "code";
}
