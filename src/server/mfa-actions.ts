"use server";
import "server-only";
// The two-factor step of the staff sign-in (spec §5.5, ADR-0003, TASK-019).
// Each action is a public endpoint (SEC-NEXT-001): it works only through the
// request's own cookie session (never the service role for MFA), checks the
// caller's step with codeStep() first, and signs out anyone who is not an
// active member with a step open, or whose browser holds no code-step proof
// for them (the login_pending cookie of a fresh password sign-in or a
// redeemed email link, R24). Codes are limited per user (mfa-limit.ts):
// a slot is reserved before Supabase sees the code and given back when it is
// accepted. Every refusal gets the same message. No code, secret or email is
// logged. Contract: docs/design/api-contract.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { safeErrorCode } from "./log-codes";
import { LOGIN_LIMITS } from "./login-limit";
import {
  clearCodeStepProof,
  codeStep,
  endSession,
  MFA_LIMIT,
  mfaKey,
  readCodeStepProof,
  reserveCodeUse,
  setResetMarker,
} from "./mfa-limit";
import { nowSeconds, SESSION_COOKIE, SESSION_COOKIE_ATTRIBUTES, signSessionLimit } from "./session-limit";
import { staffMember } from "./staff";
import { getSupabaseSession } from "./supabase-server";
import { hitRateLimit, refundRateLimit } from "./tickets";

export type FactorState = { error: string | null };

const CODE_ERROR = "El código no es válido. Intenta de nuevo.";
const refused: FactorState = { error: CODE_ERROR };
const Code = z.string().regex(/^\d{6}$/);
/** The authenticator app's label for the account. */
const ISSUER = "Mesa de ayuda";
const QR_PREFIX = "data:image/svg+xml;utf-8,";

/**
 * Starts setting up the authenticator: only for an active member with no
 * factor that counts, inside the setup window. Earlier unfinished set-ups are
 * removed first. Returns the QR code (SVG markup), the secret for manual
 * entry and the new factor's id.
 */
export async function startFactorSetup(): Promise<
  { ok: true; qrSvg: string; secret: string; factorId: string } | { ok: false; error: "forbidden" | "failed" }
> {
  const session = await getSupabaseSession();
  const step = await codeStep(session);
  if (!step) {
    await endSession(session);
    return { ok: false, error: "forbidden" };
  }
  if (step.step !== "setup") return { ok: false, error: "forbidden" };
  for (const factor of step.factors) {
    if (factor.status !== "unverified") continue;
    const { error } = await session.auth.mfa.unenroll({ factorId: factor.id });
    if (error) console.error(`mfa: unfinished factor not removed [${safeErrorCode(error)}]`);
  }
  const { data, error } = await session.auth.mfa.enroll({ factorType: "totp", issuer: ISSUER });
  if (error || !data || data.type !== "totp") {
    console.error(`mfa: enroll failed [${safeErrorCode(error)}]`);
    return { ok: false, error: "failed" };
  }
  // Supabase returns `data:image/svg+xml;utf-8,` + an XML prolog + the <svg>.
  const qr = data.totp.qr_code;
  const start = qr.startsWith(QR_PREFIX) ? qr.indexOf("<svg") : -1;
  if (start === -1) {
    console.error("mfa: enroll returned no SVG QR code");
    return { ok: false, error: "failed" };
  }
  const qrSvg = qr.slice(start);
  return { ok: true, qrSvg, secret: data.totp.secret, factorId: data.id };
}

/** Confirms the factor being set up with its first code (fields `factorId`, `code`). */
export async function confirmFactor(_prev: FactorState, form: FormData): Promise<FactorState> {
  const session = await getSupabaseSession();
  const step = await codeStep(session);
  if (!step) {
    await endSession(session);
    return refused;
  }
  const code = Code.safeParse(form.get("code"));
  const factorId = String(form.get("factorId") ?? "");
  // Only the caller's own factor that is being set up.
  const pending = step.factors.find((f) => f.id === factorId && f.status === "unverified" && f.factor_type === "totp");
  if (step.step !== "setup" || !code.success || !pending) return refused;
  if (!(await tryCode(session, step.userId, pending.id, code.data))) return refused;
  return finish(session, step.userId, "/inbox");
}

/**
 * Checks the code of the caller's authenticator (field `code`). With
 * `siguiente=contrasena`, and only when the code step was reached through a
 * redeemed recovery link (a link proof, keys null), it sets the password
 * reset marker (R32) and continues to /cuenta/contrasena (account-actions.ts);
 * otherwise, and for any other value, /inbox.
 */
export async function verifyCode(_prev: FactorState, form: FormData): Promise<FactorState> {
  const session = await getSupabaseSession();
  const step = await codeStep(session);
  if (!step) {
    await endSession(session);
    return refused;
  }
  const code = Code.safeParse(form.get("code"));
  // The newest verified authenticator (normally the only one).
  const factor = step.factors
    .filter((f) => f.status === "verified" && f.factor_type === "totp")
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (step.step !== "code" || !code.success || !factor) return refused;
  // Read before onAal2 consumes it: a proof without login keys comes from a
  // redeemed email link (redeemAccountLink sends only recovery links to the
  // code step), so only then does the code open the password reset (R32).
  const fromLink = (await readCodeStepProof(step.userId))?.keys === null;
  if (!(await tryCode(session, step.userId, factor.id, code.data))) return refused;
  const reset = fromLink && form.get("siguiente") === "contrasena";
  return finish(session, step.userId, reset ? "/cuenta/contrasena" : "/inbox", reset);
}

/**
 * Tries one code. First it must never have been tried for this user
 * (reserveCodeUse: single use, so a seen code cannot be replayed in another
 * browser). A replay is refused before the failure limit, so replaying a
 * code cannot spend the person's 5 failure slots. Then a failure slot is
 * reserved (atomically, so parallel codes cannot get past the limit) and
 * given back only when Supabase accepts the code. Fails closed when the
 * counter is down.
 */
async function tryCode(session: SupabaseClient, userId: string, factorId: string, code: string): Promise<boolean> {
  let key: string;
  try {
    if (!(await reserveCodeUse(userId, code))) return false;
    key = mfaKey(userId);
    if (!(await hitRateLimit(key, MFA_LIMIT.limit, MFA_LIMIT.windowSeconds))) return false;
  } catch (error) {
    console.error(`mfa: rate limit unavailable [${safeErrorCode(error)}]`);
    return false;
  }
  const { error } = await session.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) return false;
  try {
    await refundRateLimit(key, MFA_LIMIT.windowSeconds);
  } catch (refundError) {
    // The code was accepted; a lost refund only counts it as one failure.
    console.error(`mfa: reserved slot not refunded [${safeErrorCode(refundError)}]`);
  }
  return true;
}

/**
 * After an accepted code: the session must now pass is_staff() (aal2, a
 * factor inside the window, a session after the cutoff), else it is signed
 * out with the same message. Then onAal2 and the redirect. staffMember, not
 * staffCaller: the session-limit cookie is set only by onAal2.
 */
async function finish(
  session: SupabaseClient,
  userId: string,
  to: "/inbox" | "/cuenta/contrasena",
  resetMarker = false,
): Promise<FactorState> {
  const caller = await staffMember(session);
  if (!caller || caller.userId !== userId) {
    await endSession(session);
    return refused;
  }
  await onAal2(userId);
  if (resetMarker) {
    try {
      await setResetMarker(userId);
    } catch (error) {
      // Without it setPassword refuses; the person asks for a new link.
      console.error(`mfa: reset marker not set [${safeErrorCode(error)}]`);
    }
  }
  redirect(to);
}

/**
 * Runs once the session has reached aal2 as active staff: gives back the
 * login failure slots signIn reserved (only when the signed login_pending
 * cookie names this user) and clears that cookie, then starts the session
 * limits (spec §5.5): sets the signed staff_session_limit cookie with the
 * login time. Without it the staff pages close the session (fail closed).
 * Not exported: a "use server" export would be a public endpoint.
 */
async function onAal2(userId: string): Promise<void> {
  const pending = await readCodeStepProof(userId);
  await clearCodeStepProof();
  if (pending?.keys) {
    try {
      await refundRateLimit(pending.keys.emailIp, LOGIN_LIMITS.perEmailIp.windowSeconds);
      await refundRateLimit(pending.keys.email, LOGIN_LIMITS.perEmail.windowSeconds);
    } catch (error) {
      // The sign-in succeeded; a lost refund only counts it as one failure.
      console.error(`login: reserved slot not refunded [${safeErrorCode(error)}]`);
    }
  }
  try {
    const now = nowSeconds();
    (await cookies()).set(SESSION_COOKIE, signSessionLimit({ userId, loginAt: now, lastAt: now }), { ...SESSION_COOKIE_ATTRIBUTES });
  } catch (error) {
    // Without the cookie the first staff page signs this session out again.
    console.error(`login: session-limit cookie not set [${safeErrorCode(error)}]`);
  }
}
