"use server";
import "server-only";
// Login and logout. Email and password only (no sign-up, no social login, no
// second factor: ADR-014 §11). Before Supabase sees the password, the attempt
// is counted per client IP and per email hash (login-limit.ts); over either
// limit, or for a user outside `staff`, the answer is the same message as a
// wrong password. Contract: docs/design/api-contract.md.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { safeErrorCode } from "./log-codes";
import { clientIp, LOGIN_LIMITS, loginLimitKeys } from "./login-limit";
import { staffUserId } from "./staff";
import { getSupabaseSession } from "./supabase-server";
import { hitRateLimit } from "./tickets";

export type LoginState = { error: string | null; email: string };

const LOGIN_ERROR = "Correo o contraseña incorrectos.";
const Credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(1024) });

/** True when this attempt is within both limits. The IP is checked first; a refused IP counts nothing for the email. */
async function withinLoginLimits(email: string): Promise<boolean> {
  const keys = loginLimitKeys(email, clientIp(await headers()));
  const { perEmail, perIp } = LOGIN_LIMITS;
  try {
    if (!(await hitRateLimit(keys.ip, perIp.limit, perIp.windowSeconds))) return false;
    return await hitRateLimit(keys.email, perEmail.limit, perEmail.windowSeconds);
  } catch (error) {
    // Fails closed: without the counter, no attempt reaches Supabase.
    console.error(`login: rate limit unavailable [${safeErrorCode(error)}]`);
    return false;
  }
}

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const raw = { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") };
  // Surrounding spaces are not part of an address (and do not make a new limit bucket).
  const input = Credentials.safeParse({ ...raw, email: raw.email.trim() });
  if (!input.success) return { error: LOGIN_ERROR, email: raw.email.slice(0, 254) };
  if (!(await withinLoginLimits(input.data.email))) return { error: LOGIN_ERROR, email: input.data.email };
  const session = await getSupabaseSession();
  const { error } = await session.auth.signInWithPassword(input.data);
  if (error || !(await staffUserId(session))) {
    if (!error) await session.auth.signOut();
    return { error: LOGIN_ERROR, email: input.data.email };
  }
  redirect("/inbox");
}

export async function signOut(): Promise<void> {
  const session = await getSupabaseSession();
  await session.auth.signOut();
  redirect("/login");
}
