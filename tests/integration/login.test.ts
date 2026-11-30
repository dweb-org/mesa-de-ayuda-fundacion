// Staff login against the local Supabase stack (npm run test:integration):
// Turnstile is checked first, then the per-email+IP, per-email and per-IP
// limits run before Supabase sees the password, and every refusal gets the
// same generic message. A right password leads to the two-factor step; the
// reserved failure slots are given back only when the code is accepted
// (TASK-019). next/headers, next/navigation, Turnstile and the cookie-bound
// session client are replaced; Auth, MFA and hit_rate_limit are real.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  headers: new Headers(),
  /** Headers handed to the next calls of headers(), one each (parallel attempts from different IPs). */
  queue: [] as Headers[],
  sessions: [] as unknown[],
  /** When set, getSupabaseSession() returns this client (the code step continues the password step's session). */
  current: null as unknown,
  /** The browser's cookies as the actions set them (name -> value and options). */
  cookies: new Map<string, { value: string; options: Record<string, unknown> }>(),
  turnstile: true,
}));
vi.mock("next/headers", () => ({
  headers: async () => ctx.queue.shift() ?? ctx.headers,
  cookies: async () => ({
    get: (name: string) => (ctx.cookies.has(name) ? { name, value: ctx.cookies.get(name)?.value } : undefined),
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      if (options.maxAge === 0) ctx.cookies.delete(name);
      else ctx.cookies.set(name, { value, options });
    },
    delete: (name: string) => ctx.cookies.delete(name),
  }),
}));
vi.mock("@/server/turnstile", () => ({
  verifyTurnstile: vi.fn(async (token: unknown) => ctx.turnstile && typeof token === "string" && token.length > 0),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/server/supabase-server", () => ({
  getSupabaseSession: async () => {
    if (ctx.current) return ctx.current;
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    vi.spyOn(client.auth, "signInWithPassword");
    ctx.sessions.push(client);
    return client;
  },
}));

import { totpCode } from "../helpers/totp";
import { signIn } from "@/server/auth-actions";
import { confirmFactor, startFactorSetup, verifyCode } from "@/server/mfa-actions";
import { LOGIN_LIMITS, loginLimitKeys } from "@/server/login-limit";
import { verifyTurnstile } from "@/server/turnstile";
import { hitRateLimit } from "@/server/tickets";
import { getSupabaseAdmin } from "@/server/supabase-admin";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const GENERIC = "Correo o contraseña incorrectos.";
const userIds: string[] = [];

function form(email: string, password: string, turnstileToken: string | null = "token-de-prueba"): FormData {
  const f = new FormData();
  f.set("email", email);
  f.set("password", password);
  if (turnstileToken !== null) f.set("cf-turnstile-response", turnstileToken);
  return f;
}

function fromIp(ip: string) {
  ctx.headers = new Headers({ "x-forwarded-for": `${ip}, 10.0.0.1` });
}

async function attempt(email: string, password: string, turnstileToken?: string | null) {
  ctx.sessions.length = 0;
  ctx.cookies.clear();
  try {
    return await signIn({ error: null, email: "" }, form(email, password, turnstileToken));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("redirect:")) return error.message;
    throw error;
  }
}

/** Whether the last attempt reached Supabase Auth. */
function reachedAuth(): boolean {
  const last = ctx.sessions.at(-1) as SupabaseClient | undefined;
  return last !== undefined && vi.mocked(last.auth.signInWithPassword).mock.calls.length > 0;
}

/** Parallel attempts; `ips` gives each its own client IP. Returns each result and how many reached Supabase Auth. */
async function parallel(email: string, password: string, ips: string[]) {
  ctx.sessions.length = 0;
  ctx.queue = ips.map((ip) => new Headers({ "x-forwarded-for": ip }));
  const results = await Promise.all(
    ips.map((_, i) => signIn({ error: null, email: "" }, form(email, password)).catch((e: Error) => e.message)),
  );
  const reached = (ctx.sessions as SupabaseClient[]).filter((c) => vi.mocked(c.auth.signInWithPassword).mock.calls.length > 0).length;
  return { results, reached };
}

type User = { email: string; password: string; userId: string; secret?: string; used: Set<string> };

/**
 * A code this user has not used yet: codes are single-use (TASK-019 fix
 * round 1), so repeated sign-ins take the codes of the previous, current or
 * next 30-second step, all of which Supabase accepts.
 */
function freshCode(user: User): string {
  if (!user.secret) throw new Error("no authenticator yet");
  const now = Date.now() / 1000;
  for (const offset of [0, -30, 30]) {
    const code = totpCode(user.secret, now + offset);
    if (!user.used.has(code)) {
      user.used.add(code);
      return code;
    }
  }
  throw new Error("no unused code in the accepted steps");
}

async function staffUser(label: string, staff = true): Promise<User> {
  const email = `${label}.${run}@example.org`;
  const password = randomBytes(18).toString("base64url");
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  userIds.push(data.user.id);
  if (staff) {
    // A direct insert with an open setup window (as an invite opens it); the
    // first full sign-in sets up the authenticator through the app (R16).
    const { error: staffError } = await db.from("staff").insert({
      user_id: data.user.id,
      role: "admin",
      display_name: `Prueba ${label}`,
      mfa_setup_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    });
    if (staffError) throw staffError;
  }
  return { email, password, userId: data.user.id, used: new Set<string>() };
}

async function codeStep(action: () => Promise<unknown>): Promise<unknown> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("redirect:")) return error.message;
    throw error;
  }
}

/**
 * A full staff sign-in: the password (to the two-factor step), then the code
 * in the same session. The first one sets up the authenticator
 * (startFactorSetup + confirmFactor); later ones enter a code (verifyCode),
 * each time one not used before (codes are single-use).
 * Returns where the code step sent the browser.
 */
async function signInFully(user: User): Promise<unknown> {
  expect(await attempt(user.email, user.password)).toBe("redirect:/cuenta/segundo-factor");
  ctx.current = ctx.sessions.at(-1);
  try {
    if (!user.secret) {
      const setup = await startFactorSetup();
      if (!setup.ok) throw new Error(`setup refused: ${setup.error}`);
      user.secret = setup.secret;
      const f = new FormData();
      f.set("factorId", setup.factorId);
      f.set("code", freshCode(user));
      return await codeStep(() => confirmFactor({ error: null }, f));
    }
    const f = new FormData();
    f.set("code", freshCode(user));
    return await codeStep(() => verifyCode({ error: null }, f));
  } finally {
    ctx.current = null;
  }
}

async function clearLoginLimits() {
  const { error } = await db.from("rate_limits").delete().like("key", "login:%");
  if (error) throw error;
}

beforeAll(clearLoginLimits);
beforeEach(() => {
  ctx.sessions.length = 0;
  ctx.current = null;
  ctx.turnstile = true;
  vi.mocked(verifyTurnstile).mockClear();
});
afterAll(async () => {
  await clearLoginLimits();
  // staff.user_id is ON DELETE RESTRICT: staff rows go before their users.
  const { error: staffError } = await db.from("staff").delete().in("user_id", userIds);
  if (staffError) throw staffError;
  for (const id of userIds) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

async function bucketCount(key: string): Promise<number> {
  const { data, error } = await db.from("rate_limits").select("count").eq("key", key);
  if (error) throw error;
  return (data ?? []).reduce((sum, r) => sum + (r.count as number), 0);
}

// A full sign-in now includes the two-factor step: more Auth round trips per case.
describe("staff login limits", { timeout: 20_000 }, () => {
  it("are 5 failures per 15 minutes per email+IP, 60 per hour per email, and 20 attempts per 15 minutes per IP", () => {
    expect(LOGIN_LIMITS).toEqual({
      perEmailIp: { limit: 5, windowSeconds: 900 },
      perEmail: { limit: 60, windowSeconds: 3600 },
      perIp: { limit: 20, windowSeconds: 900 },
    });
  });

  it("the right password signs in", async () => {
    fromIp("203.0.113.10");
    const user = await staffUser("ok");
    expect(await signInFully(user)).toBe("redirect:/inbox");
  });

  it("5 failures from one IP lock that email+IP (before Supabase, generic message); the same email from another IP still signs in", async () => {
    fromIp("203.0.113.20");
    const user = await staffUser("lock");
    for (let i = 0; i < 5; i += 1) {
      // Case and spaces do not make a new bucket.
      const email = i % 2 === 0 ? user.email.toUpperCase() : ` ${user.email} `;
      expect(await attempt(email, "contraseña-equivocada")).toEqual({ error: GENERIC, email: expect.any(String) });
      expect(reachedAuth()).toBe(true);
    }
    expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
    expect(reachedAuth()).toBe(false);

    // Another IP is not locked by them.
    fromIp("203.0.113.21");
    expect(await signInFully(user)).toBe("redirect:/inbox");

    // Keys are HMACs: no raw email or IP.
    const { data } = await db.from("rate_limits").select("key").like("key", "login:%");
    const keys = (data ?? []).map((r) => r.key as string);
    const expected = loginLimitKeys(user.email, "203.0.113.20");
    expect(keys).toContain(expected.emailIp);
    expect(keys).toContain(expected.email);
    expect(keys).toContain(expected.ip);
    for (const key of keys) {
      expect(key).not.toContain("@");
      expect(key).not.toContain("203.0.113");
    }
  });

  it("a successful sign-in never counts towards the email+IP or email limits (its reserved slot is refunded)", async () => {
    fromIp("203.0.113.40");
    const user = await staffUser("success");
    for (let i = 0; i < 3; i += 1) expect(await signInFully(user)).toBe("redirect:/inbox");
    const keys = loginLimitKeys(user.email, "203.0.113.40");
    expect(await bucketCount(keys.emailIp)).toBe(0);
    expect(await bucketCount(keys.email)).toBe(0);
    // Only the per-IP counter saw them.
    expect(await bucketCount(keys.ip)).toBe(3);
    // A wrong password afterwards still reaches Supabase and counts once.
    expect(await attempt(user.email, "contraseña-equivocada")).toEqual({ error: GENERIC, email: user.email });
    expect(reachedAuth()).toBe(true);
    expect(await bucketCount(keys.emailIp)).toBe(1);
    expect(await bucketCount(keys.email)).toBe(1);
  });

  it("60 failures per hour for one email, from any IPs, lock it everywhere", async () => {
    const user = await staffUser("cap");
    const keys = loginLimitKeys(user.email, "198.51.100.50");
    // 59 earlier failures are counted straight into the email bucket; the 60th goes through signIn.
    for (let i = 0; i < 59; i += 1) await hitRateLimit(keys.email, 1000, LOGIN_LIMITS.perEmail.windowSeconds);
    fromIp("198.51.100.50");
    expect(await attempt(user.email, "contraseña-equivocada")).toEqual({ error: GENERIC, email: user.email });
    expect(reachedAuth()).toBe(true);
    for (const ip of ["198.51.100.50", "198.51.100.51"]) {
      fromIp(ip);
      expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
      expect(reachedAuth()).toBe(false);
    }
  });

  it("parallel attempts from one IP: no more than 5 reach Supabase for that email+IP, the rest are refused", async () => {
    const user = await staffUser("burst");
    const ip = "198.51.100.60";
    const keys = loginLimitKeys(user.email, ip);
    // 2 earlier failures, so 3 slots are left; 10 attempts race for them.
    for (let i = 0; i < 2; i += 1) await hitRateLimit(keys.emailIp, 1000, LOGIN_LIMITS.perEmailIp.windowSeconds);
    const { results, reached } = await parallel(user.email, "contraseña-equivocada", Array(10).fill(ip));
    expect(reached).toBe(3);
    expect(results).toHaveLength(10);
    for (const r of results) expect(r).toEqual({ error: GENERIC, email: user.email });
  });

  it("a success does not reduce headroom: 4 failures, a success, then exactly 1 more failure is tried", async () => {
    const user = await staffUser("refund");
    const ip = "198.51.100.70";
    const keys = loginLimitKeys(user.email, ip);
    for (let i = 0; i < 3; i += 1) await hitRateLimit(keys.emailIp, 1000, LOGIN_LIMITS.perEmailIp.windowSeconds);
    fromIp(ip);
    expect(await attempt(user.email, "contraseña-equivocada")).toEqual({ error: GENERIC, email: user.email }); // 4th
    expect(await signInFully(user)).toBe("redirect:/inbox"); // reserved 5th, refunded with the code
    expect(await bucketCount(keys.emailIp)).toBe(4);
    expect(await attempt(user.email, "contraseña-equivocada")).toEqual({ error: GENERIC, email: user.email }); // 5th
    expect(reachedAuth()).toBe(true);
    expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
    expect(reachedAuth()).toBe(false);
  });

  it("the per-email cap of 60 holds across several IPs in parallel", async () => {
    const user = await staffUser("capburst");
    const keys = loginLimitKeys(user.email, "198.51.100.80");
    for (let i = 0; i < 57; i += 1) await hitRateLimit(keys.email, 1000, LOGIN_LIMITS.perEmail.windowSeconds);
    const ips = Array.from({ length: 8 }, (_, i) => `198.51.100.${81 + i}`);
    const { reached } = await parallel(user.email, "contraseña-equivocada", ips);
    expect(reached).toBe(3);
  });

  it("a valid user outside staff gets the generic message, keeps no session, and counts as one failure", async () => {
    fromIp("203.0.113.60");
    const user = await staffUser("nostaff", false);
    expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
    expect(reachedAuth()).toBe(true);
    const client = ctx.sessions.at(-1) as SupabaseClient;
    expect((await client.auth.getSession()).data.session).toBeNull();
    const keys = loginLimitKeys(user.email, "203.0.113.60");
    expect(await bucketCount(keys.emailIp)).toBe(1);
    expect(await bucketCount(keys.email)).toBe(1);
  });

  it("after 20 attempts from one IP, the 21st is refused for any email; another IP is not affected", async () => {
    fromIp("198.51.100.7");
    // 19 earlier attempts from this IP are counted straight into its bucket (so
    // the test stays under Supabase Auth's own local sign-in limit); the 20th
    // goes through signIn.
    const { ip } = loginLimitKeys("nadie@example.org", "198.51.100.7");
    for (let i = 0; i < 19; i += 1) await hitRateLimit(ip, 1000, LOGIN_LIMITS.perIp.windowSeconds);
    expect(await attempt(`nadie.${run}@example.org`, "x")).toEqual({ error: GENERIC, email: `nadie.${run}@example.org` });
    expect(reachedAuth()).toBe(true);
    const user = await staffUser("ip");
    expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
    expect(reachedAuth()).toBe(false);

    ctx.headers = new Headers({ "x-real-ip": "198.51.100.8", "x-forwarded-for": "198.51.100.7" });
    expect(await signInFully(user)).toBe("redirect:/inbox");
  });

  it("a malformed email is refused with the same message and counts nothing", async () => {
    fromIp("203.0.113.30");
    expect(await attempt("no-es-un-correo", "x")).toEqual({ error: GENERIC, email: "no-es-un-correo" });
    expect(ctx.sessions).toHaveLength(0);
  });

  it("without LOGIN_LIMIT_SECRET no attempt reaches Supabase, and the message is the same", async () => {
    fromIp("203.0.113.50");
    const user = await staffUser("nosecret");
    const secret = process.env.LOGIN_LIMIT_SECRET;
    delete process.env.LOGIN_LIMIT_SECRET;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
      expect(ctx.sessions).toHaveLength(0);
    } finally {
      process.env.LOGIN_LIMIT_SECRET = secret;
      spy.mockRestore();
    }
  });

  it("a missing or failed Turnstile check gets the generic message before any limit or Supabase", async () => {
    fromIp("203.0.113.70");
    const user = await staffUser("turnstile");
    const keys = loginLimitKeys(user.email, "203.0.113.70");
    expect(await attempt(user.email, user.password, null)).toEqual({ error: GENERIC, email: user.email });
    expect(ctx.sessions).toHaveLength(0);
    ctx.turnstile = false;
    expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
    expect(ctx.sessions).toHaveLength(0);
    expect(verifyTurnstile).toHaveBeenLastCalledWith("token-de-prueba");
    expect(await bucketCount(keys.ip)).toBe(0);
    expect(await bucketCount(keys.emailIp)).toBe(0);
    expect(await bucketCount(keys.email)).toBe(0);
  });

  it("a right password leads to the two-factor step and still counts until the code is accepted", async () => {
    fromIp("203.0.113.80");
    const user = await staffUser("pending");
    const keys = loginLimitKeys(user.email, "203.0.113.80");
    expect(await attempt(user.email, user.password)).toBe("redirect:/cuenta/segundo-factor");
    expect(await bucketCount(keys.emailIp)).toBe(1);
    expect(await bucketCount(keys.email)).toBe(1);
    // The reserved keys travel in a signed, httpOnly cookie for the code step.
    const pending = ctx.cookies.get("login_pending");
    expect(pending?.options).toMatchObject({ httpOnly: true, sameSite: "lax", maxAge: 600 });
    expect(pending?.value).not.toContain("@");
    // The session is at aal1: no staff access before the code.
    const client = ctx.sessions.at(-1) as SupabaseClient;
    expect((await client.rpc("is_staff")).data).toBe(false);
  });

  it("a removed member gets the generic message, keeps no session, and counts as one failure", async () => {
    fromIp("203.0.113.90");
    const user = await staffUser("removed");
    const { error } = await db.from("staff").update({ removed_at: new Date().toISOString() }).eq("user_id", user.userId);
    if (error) throw error;
    expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
    expect(reachedAuth()).toBe(true);
    const client = ctx.sessions.at(-1) as SupabaseClient;
    expect((await client.auth.getSession()).data.session).toBeNull();
    expect(ctx.cookies.has("login_pending")).toBe(false);
    expect(await bucketCount(loginLimitKeys(user.email, "203.0.113.90").emailIp)).toBe(1);
  });

  it("a member with no authenticator and a closed setup window gets the generic message and keeps no session", async () => {
    fromIp("203.0.113.91");
    const user = await staffUser("closed");
    const { error } = await db
      .from("staff")
      .update({ mfa_setup_until: new Date(Date.now() - 60_000).toISOString() })
      .eq("user_id", user.userId);
    if (error) throw error;
    expect(await attempt(user.email, user.password)).toEqual({ error: GENERIC, email: user.email });
    const client = ctx.sessions.at(-1) as SupabaseClient;
    expect((await client.auth.getSession()).data.session).toBeNull();
  });
});
