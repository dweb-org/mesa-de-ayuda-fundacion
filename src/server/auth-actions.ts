"use server";
import "server-only";
// Login and logout, password step (spec §5.5, ADR-0003; supersedes the "no
// second factor" of ADR-014 §11). Turnstile is checked first. Then, before
// Supabase sees the password, the attempt is checked against three limits
// (login-limit.ts): every attempt per client IP, and FAILED sign-ins per
// email+IP (tight) and per email (loose cap). The two failure buckets are
// reserved atomically before the password is tried (so parallel attempts
// cannot get past them). A right password of an active member leads to the
// two-factor step (/cuenta/segundo-factor); the reserved slots travel in the
// signed login_pending cookie and are given back only when the code is
// accepted (mfa-actions.ts), so a right password with a wrong code still
// counts. A failed check, a limit, or a user outside `staff` (or with no
// two-factor step open) gets the same message as a wrong password, and keeps
// no session. Contract: docs/design/api-contract.md.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { safeErrorCode } from "./log-codes";
import { clientIp, LOGIN_LIMITS, loginLimitKeys } from "./login-limit";
import {
  endSession,
  LOGIN_PENDING_COOKIE,
  LOGIN_PENDING_MAX_AGE_SECONDS,
  signInStep,
  signLoginPending,
} from "./mfa-limit";
import { SESSION_COOKIE, SESSION_COOKIE_ATTRIBUTES } from "./session-limit";
import { getSupabaseSession } from "./supabase-server";
import { hitRateLimit } from "./tickets";
import { verifyTurnstile } from "./turnstile";

export type LoginState = { error: string | null; email: string };

const LOGIN_ERROR = "Correo o contraseña incorrectos.";
const Credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(1024) });

type Keys = ReturnType<typeof loginLimitKeys>;

/**
 * The keys for this attempt when it is within every limit, else null. Each
 * bucket is hit (atomically) in turn, stopping at the first refusal, so a slot
 * in both failure buckets is reserved before Supabase sees the password.
 * Fails closed: without the counter or the secret, no attempt reaches Supabase.
 */
async function reserveLoginLimits(email: string): Promise<Keys | null> {
  try {
    const keys = loginLimitKeys(email, clientIp(await headers()));
    const { perEmailIp, perEmail, perIp } = LOGIN_LIMITS;
    if (!(await hitRateLimit(keys.ip, perIp.limit, perIp.windowSeconds))) return null;
    if (!(await hitRateLimit(keys.emailIp, perEmailIp.limit, perEmailIp.windowSeconds))) return null;
    if (!(await hitRateLimit(keys.email, perEmail.limit, perEmail.windowSeconds))) return null;
    return keys;
  } catch (error) {
    console.error(`login: rate limit unavailable [${safeErrorCode(error)}]`);
    return null;
  }
}

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const raw = { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") };
  // Turnstile first: a failed check touches no limit and never reaches Supabase.
  if (!(await verifyTurnstile(form.get("cf-turnstile-response")))) {
    return { error: LOGIN_ERROR, email: raw.email.slice(0, 254) };
  }
  // Surrounding spaces are not part of an address (and do not make a new limit bucket).
  const input = Credentials.safeParse({ ...raw, email: raw.email.trim() });
  if (!input.success) return { error: LOGIN_ERROR, email: raw.email.slice(0, 254) };
  const keys = await reserveLoginLimits(input.data.email);
  if (!keys) return { error: LOGIN_ERROR, email: input.data.email };
  const session = await getSupabaseSession();
  const { error } = await session.auth.signInWithPassword(input.data);
  if (error) return { error: LOGIN_ERROR, email: input.data.email };
  // staff_member_status(), not is_staff(): the session is at aal1 here.
  const step = await signInStep(session);
  if (!step) {
    // Not an active member, or no two-factor step open: no session may stay
    // behind, and the reserved slot stays counted as a failure.
    await endSession(session);
    return { error: LOGIN_ERROR, email: input.data.email };
  }
  try {
    (await cookies()).set(
      LOGIN_PENDING_COOKIE,
      signLoginPending({ userId: step.userId, keys: { emailIp: keys.emailIp, email: keys.email } }),
      {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/cuenta",
        maxAge: LOGIN_PENDING_MAX_AGE_SECONDS,
      },
    );
  } catch (cookieError) {
    // Without it the slots are not refunded: the sign-in counts as one failure.
    console.error(`login: pending cookie not set [${safeErrorCode(cookieError)}]`);
  }
  redirect("/cuenta/segundo-factor");
}

/** "Cerrar sesión": signs out the Supabase session and clears the session-limit cookie (spec §5.5). */
export async function signOut(): Promise<void> {
  const session = await getSupabaseSession();
  await session.auth.signOut();
  try {
    (await cookies()).set(SESSION_COOKIE, "", { ...SESSION_COOKIE_ATTRIBUTES, maxAge: 0 });
  } catch (error) {
    console.error(`login: session-limit cookie not cleared [${safeErrorCode(error)}]`);
  }
  redirect("/login");
}
