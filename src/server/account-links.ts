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
import { hasResetMarker, LOGIN_PENDING_MAX_AGE_SECONDS, readCodeStepProof, signInStep } from "./mfa-limit";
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
 * What an account email is for (ruling R31); it picks the wording, not the
 * link type: "invite" (a new person, an `invite` link), "resend" (Reenviar
 * invitación: `invite` while the user is unconfirmed, else `recovery`, spec
 * §5.3; still reads as an invitation), "reset" (forgot password, `recovery`).
 */
export type AccountLinkPurpose = "invite" | "resend" | "reset";

const PURPOSE_TYPES: Record<AccountLinkPurpose, readonly AccountLinkType[]> = {
  invite: ["invite"],
  resend: ["invite", "recovery"],
  reset: ["recovery"],
};

/**
 * Generates a one-time link of `type` with the service role and emails it
 * with the wording of `purpose` (invitation for "invite" and "resend", reset
 * for "reset"). `invite` creates the Auth user, or replaces the pending
 * invite of a user who never confirmed (same user id); an email with a
 * confirmed account throws AccountLinkError "email_exists". `recovery` needs
 * an existing user. A new link replaces the person's earlier link of the
 * same kind. `mailed` is false when the email could not be sent within the
 * budget (the link is still valid; the caller may resend). Throws
 * AccountLinkError when no link was made, or "failed" for a type the
 * purpose does not allow (nothing generated). `beforeMail`, when given, runs
 * after the link is made and before the email (the user id is known then):
 * false sends nothing (`mailed` false); a throw propagates, unmailed.
 */
export async function sendAccountLink(
  type: AccountLinkType,
  email: string,
  name: string,
  purpose: AccountLinkPurpose,
  beforeMail?: (userId: string) => Promise<boolean>,
): Promise<{ userId: string; mailed: boolean }> {
  if (!PURPOSE_TYPES[purpose].includes(type)) throw new AccountLinkError("failed");
  const { data, error } = await getSupabaseAdmin().auth.admin.generateLink({ type, email });
  const token = data?.properties?.hashed_token;
  if (error || !data?.user || !token) {
    if (error?.code === "email_exists") throw new AccountLinkError("email_exists");
    console.error(`account: ${type} link not generated [${error?.status ?? "unknown"}]`);
    throw new AccountLinkError("failed");
  }
  if (beforeMail && !(await beforeMail(data.user.id))) return { userId: data.user.id, mailed: false };
  const link = accountLink(type, token);
  let mailed = false;
  try {
    const mail = purpose === "reset" ? passwordResetEmail(link) : inviteEmail(name, link);
    await withinBudget(mailSendBudgetMs(), () => sendMail(email, mail.subject, mail.text, mail.html));
    mailed = true;
  } catch {
    console.error(`account: ${purpose} mail not sent`);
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
 * The target is checked again after the link is made and before it is
 * mailed (ruling R33): a member removed or reset in between gets no email.
 * `target` is resetTarget (replaceable in tests). Runs after the response
 * (after()), so its timing is not observable. Never throws and never logs
 * the email.
 */
export async function sendResetIfMember(
  email: string,
  target: (email: string) => Promise<string | null> = resetTarget,
): Promise<void> {
  try {
    const to = await target(email);
    if (to) await sendAccountLink("recovery", to, "", "reset", async () => (await target(email)) === to);
  } catch (error) {
    console.error(`account: reset not sent [${safeErrorCode(error)}]`);
  }
}

/**
 * Who may set a password in this browser now (rulings R27, R32):
 *   - "recovery": active staff at aal2 within the session limits (staffCaller)
 *     holding the password-reset marker for them, which only verifyCode sets
 *     after a recovery link's code step (≤ 10 minutes, consumed by
 *     setPassword); the TOTP verification must also be under 10 minutes old;
 *   - "invite": an active member with no factor that counts, setup window
 *     open, holding the code-step proof of a redeemed email link (keys null);
 *   - "code": any other member at aal1 holding a code-step proof, who must
 *     take the two-factor step first; "stale": staff at aal2 without a
 *     valid marker (a normal sign-in) or with an older code;
 *   - null: anyone else (the caller signs the session out).
 * Fails closed.
 */
export async function passwordAccess(session: SupabaseClient): Promise<"recovery" | "invite" | "code" | "stale" | null> {
  const caller = await staffCaller(session);
  if (caller) {
    if (!(await hasResetMarker(caller.userId))) return "stale";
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

/**
 * True when the link just redeemed for `userId` was issued at or after the
 * member's sessions_valid_after (ruling R30): a link from before a factor
 * reset or a removal must not open the new setup window. The issue time is
 * the Auth user's invited_at (invite) or recovery_sent_at (recovery), read
 * with the service role. Fails closed (false) on a missing time or an error.
 */
export async function linkIssuedAfterCutoff(userId: string, type: AccountLinkType): Promise<boolean> {
  try {
    const admin = getSupabaseAdmin();
    const [{ data: userData, error: userError }, { data: row, error: rowError }] = await Promise.all([
      admin.auth.admin.getUserById(userId),
      admin.from("staff").select("sessions_valid_after").eq("user_id", userId).maybeSingle(),
    ]);
    if (userError || rowError || !userData.user || !row) return false;
    const issued = Date.parse((type === "invite" ? userData.user.invited_at : userData.user.recovery_sent_at) ?? "");
    if (!Number.isFinite(issued)) return false;
    const cutoff = row.sessions_valid_after as string | null;
    if (cutoff === null) return true;
    const cutoffMs = Date.parse(cutoff);
    return Number.isFinite(cutoffMs) && issued >= cutoffMs;
  } catch {
    return false;
  }
}
