"use server";
import "server-only";
// Login and logout. Email and password only (no sign-up, no social login, no
// second factor: ADR-014 §11). Before Supabase sees the password, the attempt
// is checked against three limits (login-limit.ts): every attempt per client
// IP, and FAILED sign-ins per email+IP (tight) and per email (loose cap). The
// two failure buckets are reserved atomically before the password is tried
// (so parallel attempts cannot get past them) and given back after a
// successful staff sign-in: a success never counts. Over a limit, or for a
// user outside `staff`, the answer is the same message as a wrong password. Contract: docs/design/api-contract.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { safeErrorCode } from "./log-codes";
import { clientIp, LOGIN_LIMITS, loginLimitKeys } from "./login-limit";
import { getSupabaseSession } from "./supabase-server";
import { hitRateLimit, refundRateLimit } from "./tickets";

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

/**
 * Whether the signed-in caller has an active staff row. Checked with
 * staff_member_status(), not is_staff(): right after the password the session
 * is at aal1, and is_staff() needs aal2 (TASK-017). Fails closed.
 */
async function isStaffMember(session: SupabaseClient): Promise<boolean> {
  const { data, error } = await session.rpc("staff_member_status");
  if (error) {
    console.error(`login: membership check failed [${safeErrorCode(error)}]`);
    return false;
  }
  return (data as { member?: unknown } | null)?.member === true;
}

/** Gives the reserved failure slots back after a successful staff sign-in. */
async function refundLoginFailures(keys: Keys): Promise<void> {
  const { perEmailIp, perEmail } = LOGIN_LIMITS;
  try {
    await refundRateLimit(keys.emailIp, perEmailIp.windowSeconds);
    await refundRateLimit(keys.email, perEmail.windowSeconds);
  } catch (error) {
    // The sign-in succeeded; a lost refund only counts it as one failure.
    console.error(`login: reserved slot not refunded [${safeErrorCode(error)}]`);
  }
}

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const raw = { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") };
  // Surrounding spaces are not part of an address (and do not make a new limit bucket).
  const input = Credentials.safeParse({ ...raw, email: raw.email.trim() });
  if (!input.success) return { error: LOGIN_ERROR, email: raw.email.slice(0, 254) };
  const keys = await reserveLoginLimits(input.data.email);
  if (!keys) return { error: LOGIN_ERROR, email: input.data.email };
  const session = await getSupabaseSession();
  const { error } = await session.auth.signInWithPassword(input.data);
  if (error || !(await isStaffMember(session))) {
    // A user outside `staff` signed in with a valid password: no session may
    // stay behind, and the reserved slot stays counted as a failure.
    if (!error) {
      const { error: outError } = await session.auth.signOut({ scope: "local" });
      if (outError) console.error(`login: sign-out of a non-staff user failed [${safeErrorCode(outError)}]`);
    }
    return { error: LOGIN_ERROR, email: input.data.email };
  }
  await refundLoginFailures(keys);
  redirect("/inbox");
}

export async function signOut(): Promise<void> {
  const session = await getSupabaseSession();
  await session.auth.signOut();
  redirect("/login");
}
