// A staff member's session at aal2 for integration tests (local stack only):
// creates the Auth user, inserts the staff row with an open 72-hour setup
// window (as an invite does), signs in with the password,
// enrolls a TOTP factor and verifies it, so is_staff() holds (TASK-017).
// Callers delete the staff row before the user (staff.user_id is ON DELETE
// RESTRICT).
// Session limits (TASK-020): staffCaller() also needs this browser's signed
// staff_session_limit cookie, as onAal2 sets it at sign-in. Each session made
// here gets a valid one (signed under the test-only SESSION_LIMIT_SECRET of
// vitest.integration.config.ts). A test file replaces next/headers with
// staffSessionCookies() (see staff-actions.test.ts); the store then serves
// the cookie of the session whose getUser() ran last, as one request carries
// one user's cookie. The check itself is not changed or skipped.
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { nowSeconds, SESSION_COOKIE, signSessionLimit } from "@/server/session-limit";
import { totpCode } from "./totp";

export type StaffSession = {
  client: SupabaseClient;
  userId: string;
  email: string;
  password: string;
  factorSecret: string;
};

/** The session-limit cookie per user, and the user of the current "request". */
const jar = { current: null as string | null, values: new Map<string, string>() };

/**
 * A stand-in for the cookie store of next/headers cookies(): get and set the
 * staff_session_limit cookie of the current user (set with maxAge 0 clears
 * it). Use as `vi.mock("next/headers", async () => { const { staffSessionCookies }
 * = await import("../helpers/staff-session"); return { cookies: async () => staffSessionCookies() }; })`.
 */
export function staffSessionCookies() {
  return {
    get: (name: string) => {
      const value = name === SESSION_COOKIE && jar.current ? jar.values.get(jar.current) : undefined;
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string, options: { maxAge?: number } = {}) => {
      if (name !== SESSION_COOKIE || !jar.current) return;
      if (options.maxAge === 0) jar.values.delete(jar.current);
      else jar.values.set(jar.current, value);
    },
  };
}

export async function staffSession(
  db: SupabaseClient,
  opts: { label: string; role: "admin" | "lector"; run: string },
): Promise<StaffSession> {
  const email = `${opts.label}.${opts.run}@example.org`;
  const password = randomBytes(24).toString("base64url");
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const userId = data.user.id;
  const { error: staffError } = await db
    .from("staff")
    .insert({
      user_id: userId,
      role: opts.role,
      display_name: `Prueba ${opts.label}`,
      // is_staff() counts only a factor set up inside this window (as an invite opens it).
      mfa_setup_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    });
  if (staffError) throw staffError;

  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;

  const { data: factor, error: enrollError } = await client.auth.mfa.enroll({ factorType: "totp" });
  if (enrollError) throw enrollError;
  const factorSecret = factor.totp.secret;
  const verify = (at: number) => client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: totpCode(factorSecret, at) });
  const now = Date.now() / 1000;
  let { error: verifyError } = await verify(now);
  // Near a 30-second boundary the server may already be in the next step.
  if (verifyError) ({ error: verifyError } = await verify(now + 30));
  if (verifyError) throw verifyError;

  const { data: aal, error: aalError } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError) throw aalError;
  if (aal.currentLevel !== "aal2") throw new Error(`staffSession: session is at ${aal.currentLevel}, not aal2`);

  // As onAal2 does at sign-in: a fresh session-limit cookie for this user.
  const loginAt = nowSeconds();
  jar.values.set(userId, signSessionLimit({ userId, loginAt, lastAt: loginAt }));
  // staffCaller() calls getUser() before it reads the cookie: from then on
  // the "request" is this user's.
  const getUser = client.auth.getUser.bind(client.auth);
  client.auth.getUser = ((...args: Parameters<typeof getUser>) => {
    jar.current = userId;
    return getUser(...args);
  }) as typeof client.auth.getUser;
  return { client, userId, email, password, factorSecret };
}
