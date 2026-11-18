"use server";
import "server-only";
// Login and logout. Email and password only (no sign-up, no social login, no
// second factor: ADR-014 §11). Before Supabase sees the password, the attempt
// is checked against three limits (login-limit.ts): every attempt per client
// IP, and FAILED sign-ins per email+IP (tight) and per email (loose cap). A
// success never counts. Over a limit, or for a user outside `staff`, the answer
// is the same message as a wrong password. Contract: docs/design/api-contract.md.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { safeErrorCode } from "./log-codes";
import { clientIp, LOGIN_LIMITS, loginLimitKeys } from "./login-limit";
import { staffUserId } from "./staff";
import { getSupabaseSession } from "./supabase-server";
import { hitRateLimit, peekRateLimit } from "./tickets";

export type LoginState = { error: string | null; email: string };

const LOGIN_ERROR = "Correo o contraseña incorrectos.";
const Credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(1024) });

type Keys = ReturnType<typeof loginLimitKeys>;

/**
 * The keys for this attempt when it is within every limit, else null. The IP
 * counts the attempt first (a refused IP touches nothing else); the failure
 * buckets are only read here. Fails closed: without the counter or the secret,
 * no attempt reaches Supabase.
 */
async function checkLoginLimits(email: string): Promise<Keys | null> {
  try {
    const keys = loginLimitKeys(email, clientIp(await headers()));
    const { perEmailIp, perEmail, perIp } = LOGIN_LIMITS;
    if (!(await hitRateLimit(keys.ip, perIp.limit, perIp.windowSeconds))) return null;
    if (!(await peekRateLimit(keys.emailIp, perEmailIp.limit, perEmailIp.windowSeconds))) return null;
    if (!(await peekRateLimit(keys.email, perEmail.limit, perEmail.windowSeconds))) return null;
    return keys;
  } catch (error) {
    console.error(`login: rate limit unavailable [${safeErrorCode(error)}]`);
    return null;
  }
}

/** Counts one failed sign-in against the email+IP and email buckets. */
async function recordLoginFailure(keys: Keys): Promise<void> {
  const { perEmailIp, perEmail } = LOGIN_LIMITS;
  try {
    await hitRateLimit(keys.emailIp, perEmailIp.limit, perEmailIp.windowSeconds);
    await hitRateLimit(keys.email, perEmail.limit, perEmail.windowSeconds);
  } catch (error) {
    // The attempt is already refused; a lost count only loosens the next one.
    console.error(`login: failure not counted [${safeErrorCode(error)}]`);
  }
}

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const raw = { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") };
  // Surrounding spaces are not part of an address (and do not make a new limit bucket).
  const input = Credentials.safeParse({ ...raw, email: raw.email.trim() });
  if (!input.success) return { error: LOGIN_ERROR, email: raw.email.slice(0, 254) };
  const keys = await checkLoginLimits(input.data.email);
  if (!keys) return { error: LOGIN_ERROR, email: input.data.email };
  const session = await getSupabaseSession();
  const { error } = await session.auth.signInWithPassword(input.data);
  if (error || !(await staffUserId(session))) {
    if (!error) await session.auth.signOut();
    await recordLoginFailure(keys);
    return { error: LOGIN_ERROR, email: input.data.email };
  }
  redirect("/inbox");
}

export async function signOut(): Promise<void> {
  const session = await getSupabaseSession();
  await session.auth.signOut();
  redirect("/login");
}
