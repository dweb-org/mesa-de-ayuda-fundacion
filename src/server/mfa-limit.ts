import "server-only";
// Two-factor sign-in limits (spec §5.5, TASK-019).
//   - MFA_LIMIT: failed codes per user, 5 per 15 minutes, with the existing
//     hit_rate_limit. A slot is reserved before Supabase sees the code (so
//     parallel attempts cannot get past it) and given back when the code is
//     accepted: only failures count.
//   - login_pending: the httpOnly cookie that carries the login failure slots
//     signIn reserved, so they are refunded only once the code is accepted (a
//     right password with a wrong code still counts as a failure). It holds
//     the user id and the two HMAC keys (never an email or IP), signed with
//     HMAC-SHA256 under LOGIN_LIMIT_SECRET, and expires after 10 minutes.
//   - signInStep(): which step a signed-in caller may take next (set up the
//     authenticator, enter the code, or none), shared by signIn, the
//     /cuenta/segundo-factor page and its actions so they never disagree.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Factor, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { loginLimitSecret } from "./env";
import { safeErrorCode } from "./log-codes";

export const MFA_LIMIT = { limit: 5, windowSeconds: 900 } as const;

export const LOGIN_PENDING_COOKIE = "login_pending";
export const LOGIN_PENDING_MAX_AGE_SECONDS = 600;

export type LoginPending = { userId: string; keys: { emailIp: string; email: string } };

const hmac = (secret: string, value: string) => createHmac("sha256", secret).update(value).digest("hex");

/** The rate-limit key for one user's code attempts. Throws without LOGIN_LIMIT_SECRET. */
export function mfaKey(userId: string): string {
  return `login:mfa:${hmac(loginLimitSecret(), `mfa:${userId}`)}`;
}

const Payload = z.object({
  u: z.uuid(),
  ei: z.string().regex(/^login:emailip:[0-9a-f]{64}$/),
  e: z.string().regex(/^login:email:[0-9a-f]{64}$/),
  x: z.number().int(),
});

/** The cookie value for a pending sign-in. Throws without LOGIN_LIMIT_SECRET. */
export function signLoginPending(pending: LoginPending, nowMs: number = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({
      u: pending.userId,
      ei: pending.keys.emailIp,
      e: pending.keys.email,
      x: Math.floor(nowMs / 1000) + LOGIN_PENDING_MAX_AGE_SECONDS,
    }),
  ).toString("base64url");
  return `${payload}.${hmac(loginLimitSecret(), `pending:${payload}`)}`;
}

/** The pending sign-in in a cookie value, or null when missing, altered, expired or unreadable. */
export function readLoginPending(value: string | undefined, nowMs: number = Date.now()): LoginPending | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 2 || !/^[0-9a-f]{64}$/.test(parts[1])) return null;
  const [payload, mac] = parts;
  let expected: Buffer;
  try {
    expected = Buffer.from(hmac(loginLimitSecret(), `pending:${payload}`), "hex");
  } catch {
    return null;
  }
  if (!timingSafeEqual(expected, Buffer.from(mac, "hex"))) return null;
  let parsed: z.infer<typeof Payload>;
  try {
    const result = Payload.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    if (!result.success) return null;
    parsed = result.data;
  } catch {
    return null;
  }
  if (parsed.x * 1000 < nowMs) return null;
  return { userId: parsed.u, keys: { emailIp: parsed.ei, email: parsed.e } };
}

export type SignInStep = { userId: string; step: "setup" | "code"; factors: Factor[] };

/**
 * The next two-factor step for the session's user, through their own session
 * (staff_member_status(), spec §5.5), or null when they may take none: not an
 * active member; no factor that counts and the setup window closed; or a
 * verified factor that does not count because it was set up outside the
 * window (R20: is_staff() would refuse it, so "enter the code" would loop;
 * the admin resets the factor). Fails closed on any error.
 */
export async function signInStep(session: SupabaseClient): Promise<SignInStep | null> {
  const { data: userData, error: userError } = await session.auth.getUser();
  if (userError || !userData.user) return null;
  const { data, error } = await session.rpc("staff_member_status");
  if (error) {
    console.error(`login: membership check failed [${safeErrorCode(error)}]`);
    return null;
  }
  const status = (data ?? {}) as { member?: unknown; has_factor?: unknown; setup_open?: unknown };
  if (status.member !== true) return null;
  const factors = userData.user.factors ?? [];
  const base = { userId: userData.user.id, factors };
  if (status.has_factor === true) return { ...base, step: "code" };
  if (factors.some((f) => f.status === "verified")) return null;
  return status.setup_open === true ? { ...base, step: "setup" } : null;
}

/** Signs out this browser's session (no other device). Never throws. */
export async function endSession(session: SupabaseClient): Promise<void> {
  try {
    const { error } = await session.auth.signOut({ scope: "local" });
    if (error) console.error(`login: sign-out failed [${safeErrorCode(error)}]`);
  } catch (error) {
    console.error(`login: sign-out failed [${safeErrorCode(error)}]`);
  }
}
