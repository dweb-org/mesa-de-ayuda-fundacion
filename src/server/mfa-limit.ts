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
//   - Single-use codes (ASVS: a TOTP code is accepted once): before Supabase
//     sees a code, reserveCodeUse() takes the key `login:mfa-used:` + HMAC of
//     the user id and the code, limit 1, never given back. Supabase alone
//     accepts the same code again while it is valid (up to about 90 s).
//   - signInStep(): which step a signed-in caller may take next (set up the
//     authenticator, enter the code, or none), shared by signIn, the
//     /cuenta/segundo-factor page and its actions so they never disagree.
//   - Code-step proof (ruling R24, TASK-020): the page and its actions also
//     require a valid login_pending cookie naming the caller (codeStep()), so
//     a code alone never opens a new staff session: it must follow a correct
//     password (signIn) or a redeemed email link (redeemAccountLink,
//     account-actions.ts). Both set it with setCodeStepProof(); onAal2
//     consumes it.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Factor, SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { z } from "zod";
import { loginLimitSecret } from "./env";
import { safeErrorCode } from "./log-codes";
import { getSupabaseAdmin } from "./supabase-admin";
import { hitRateLimit } from "./tickets";

export const MFA_LIMIT = { limit: 5, windowSeconds: 900 } as const;

export const LOGIN_PENDING_COOKIE = "login_pending";
export const LOGIN_PENDING_MAX_AGE_SECONDS = 600;

/**
 * Proof that this browser just passed the first sign-in step for `userId`.
 * `keys` are the login failure slots signIn reserved (refunded when the code
 * is accepted); null when the proof comes from a redeemed email link.
 */
export type LoginPending = { userId: string; keys: { emailIp: string; email: string } | null };

/** The login_pending cookie's attributes: only the /cuenta pages and their actions see it. */
export const LOGIN_PENDING_COOKIE_ATTRIBUTES = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/cuenta",
  maxAge: LOGIN_PENDING_MAX_AGE_SECONDS,
} as const;

const hmac = (secret: string, value: string) => createHmac("sha256", secret).update(value).digest("hex");

/** The rate-limit key for one user's code attempts. Throws without LOGIN_LIMIT_SECRET. */
export function mfaKey(userId: string): string {
  return `login:mfa:${hmac(loginLimitSecret(), `mfa:${userId}`)}`;
}

/** How long a used code stays refused (TOTP codes are valid for at most ~90 s). */
export const MFA_USED_WINDOW_SECONDS = 90;

/** The key that marks one code of one user as used. Throws without LOGIN_LIMIT_SECRET. */
export function mfaUsedKey(userId: string, code: string): string {
  return `login:mfa-used:${hmac(loginLimitSecret(), `mfa-used:${userId}|${code}`)}`;
}

/**
 * True when this code of this user had not been tried before, and marks it
 * as tried (right or wrong, never given back). hit_rate_limit counts in
 * fixed windows, so a use just before a window boundary would not be seen
 * from the next window: after the atomic hit, any other recent window
 * holding the same key also refuses. Each request writes its own window and
 * then reads the others, so of two requests racing across a boundary at
 * least one sees the other. Throws when the counter is unavailable (the
 * caller refuses).
 */
export async function reserveCodeUse(userId: string, code: string, nowMs: number = Date.now()): Promise<boolean> {
  const key = mfaUsedKey(userId, code);
  if (!(await hitRateLimit(key, 1, MFA_USED_WINDOW_SECONDS))) return false;
  const since = new Date(nowMs - 3 * MFA_USED_WINDOW_SECONDS * 1000).toISOString();
  const { data, error } = await getSupabaseAdmin()
    .from("rate_limits")
    .select("window_start")
    .eq("key", key)
    .gte("window_start", since);
  if (error) throw new Error(`rate_limits lookup failed: ${error.code}`);
  return (data ?? []).length <= 1;
}

const Payload = z
  .object({
    u: z.uuid(),
    ei: z.string().regex(/^login:emailip:[0-9a-f]{64}$/).nullable(),
    e: z.string().regex(/^login:email:[0-9a-f]{64}$/).nullable(),
    x: z.number().int(),
  })
  .refine((p) => (p.ei === null) === (p.e === null));

/** The cookie value for a pending sign-in. Throws without LOGIN_LIMIT_SECRET. */
export function signLoginPending(pending: LoginPending, nowMs: number = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({
      u: pending.userId,
      ei: pending.keys?.emailIp ?? null,
      e: pending.keys?.email ?? null,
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
  const keys = parsed.ei !== null && parsed.e !== null ? { emailIp: parsed.ei, email: parsed.e } : null;
  return { userId: parsed.u, keys };
}

/**
 * Sets the code-step proof for `pending.userId` (the signed login_pending
 * cookie, 10 minutes, path /cuenta). Call it only right after a fresh proof
 * of the first factor: signIn after a correct password, and redeemAccountLink after
 * redeeming an email link (with `keys: null`). Throws without
 * LOGIN_LIMIT_SECRET or where cookies cannot be set.
 */
export async function setCodeStepProof(pending: LoginPending): Promise<void> {
  (await cookies()).set(LOGIN_PENDING_COOKIE, signLoginPending(pending), { ...LOGIN_PENDING_COOKIE_ATTRIBUTES });
}

/** The code-step proof in this browser when it names `userId`, else null. Never throws. */
export async function readCodeStepProof(userId: string): Promise<LoginPending | null> {
  try {
    const pending = readLoginPending((await cookies()).get(LOGIN_PENDING_COOKIE)?.value);
    return pending?.userId === userId ? pending : null;
  } catch {
    return null;
  }
}

/** Removes the code-step proof; a no-op where cookies cannot be set (a Server Component). */
export async function clearCodeStepProof(): Promise<void> {
  try {
    (await cookies()).set(LOGIN_PENDING_COOKIE, "", { ...LOGIN_PENDING_COOKIE_ATTRIBUTES, maxAge: 0 });
  } catch {
    // Server Components cannot set cookies; it expires on its own.
  }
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

/**
 * The step of signInStep() only when this browser also holds the code-step
 * proof for the same user (ruling R24): used by the /cuenta/segundo-factor
 * page and its actions. Null otherwise; the caller signs the session out.
 */
export async function codeStep(session: SupabaseClient): Promise<SignInStep | null> {
  const step = await signInStep(session);
  if (!step) return null;
  return (await readCodeStepProof(step.userId)) ? step : null;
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

/**
 * The password-reset marker (ruling R32, TASK-021): proof that this browser
 * reached aal2 through a redeemed recovery link's code step (verifyCode with
 * siguiente=contrasena and a link proof), so setPassword's recovery path is
 * open for 10 minutes and once. A normal password+code sign-in never sets
 * it. httpOnly cookie, path /cuenta, holding the user id and an expiry,
 * signed with HMAC-SHA256 under LOGIN_LIMIT_SECRET with its own domain
 * (`password-reset:`), never an email.
 */
export const RESET_MARKER_COOKIE = "password_reset";

const ResetMarker = z.object({ u: z.uuid(), x: z.number().int() });

/** The marker's cookie value for `userId`. Throws without LOGIN_LIMIT_SECRET. */
export function signResetMarker(userId: string, nowMs: number = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, x: Math.floor(nowMs / 1000) + LOGIN_PENDING_MAX_AGE_SECONDS }),
  ).toString("base64url");
  return `${payload}.${hmac(loginLimitSecret(), `password-reset:${payload}`)}`;
}

/** True when `value` is a valid, unexpired marker for `userId`. Never throws. */
export function readResetMarker(value: string | undefined, userId: string, nowMs: number = Date.now()): boolean {
  if (!value) return false;
  const parts = value.split(".");
  if (parts.length !== 2 || !/^[0-9a-f]{64}$/.test(parts[1])) return false;
  try {
    const expected = Buffer.from(hmac(loginLimitSecret(), `password-reset:${parts[0]}`), "hex");
    if (!timingSafeEqual(expected, Buffer.from(parts[1], "hex"))) return false;
    const parsed = ResetMarker.safeParse(JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")));
    return parsed.success && parsed.data.u === userId && parsed.data.x * 1000 >= nowMs;
  } catch {
    return false;
  }
}

/** Sets the marker for `userId`. Throws where cookies cannot be set or without the secret. */
export async function setResetMarker(userId: string): Promise<void> {
  (await cookies()).set(RESET_MARKER_COOKIE, signResetMarker(userId), { ...LOGIN_PENDING_COOKIE_ATTRIBUTES });
}

/** True when this browser holds a valid marker for `userId`. Never throws. */
export async function hasResetMarker(userId: string): Promise<boolean> {
  try {
    return readResetMarker((await cookies()).get(RESET_MARKER_COOKIE)?.value, userId);
  } catch {
    return false;
  }
}

/** Removes the marker; a no-op where cookies cannot be set. */
export async function clearResetMarker(): Promise<void> {
  try {
    (await cookies()).set(RESET_MARKER_COOKIE, "", { ...LOGIN_PENDING_COOKIE_ATTRIBUTES, maxAge: 0 });
  } catch {
    // Server Components cannot set cookies; it expires on its own.
  }
}
