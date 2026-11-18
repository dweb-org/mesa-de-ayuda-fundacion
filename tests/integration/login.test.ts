// Staff login against the local Supabase stack (npm run test:integration):
// the per-email+IP, per-email and per-IP limits run before Supabase sees the password, and
// every refusal gets the same generic message. next/headers, next/navigation
// and the cookie-bound session client are replaced; Auth and hit_rate_limit
// are real.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  headers: new Headers(),
  sessions: [] as unknown[],
}));
vi.mock("next/headers", () => ({ headers: async () => ctx.headers }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/server/supabase-server", () => ({
  getSupabaseSession: async () => {
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    vi.spyOn(client.auth, "signInWithPassword");
    ctx.sessions.push(client);
    return client;
  },
}));

import { signIn } from "@/server/auth-actions";
import { LOGIN_LIMITS, loginLimitKeys } from "@/server/login-limit";
import { hitRateLimit } from "@/server/tickets";
import { getSupabaseAdmin } from "@/server/supabase-admin";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const GENERIC = "Correo o contraseña incorrectos.";
const userIds: string[] = [];

function form(email: string, password: string): FormData {
  const f = new FormData();
  f.set("email", email);
  f.set("password", password);
  return f;
}

function fromIp(ip: string) {
  ctx.headers = new Headers({ "x-forwarded-for": `${ip}, 10.0.0.1` });
}

async function attempt(email: string, password: string) {
  ctx.sessions.length = 0;
  try {
    return await signIn({ error: null, email: "" }, form(email, password));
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

async function staffUser(label: string) {
  const email = `${label}.${run}@example.org`;
  const password = randomBytes(18).toString("base64url");
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  userIds.push(data.user.id);
  const { error: staffError } = await db.from("staff").insert({ user_id: data.user.id });
  if (staffError) throw staffError;
  return { email, password };
}

async function clearLoginLimits() {
  const { error } = await db.from("rate_limits").delete().like("key", "login:%");
  if (error) throw error;
}

beforeAll(clearLoginLimits);
beforeEach(() => {
  ctx.sessions.length = 0;
});
afterAll(async () => {
  await clearLoginLimits();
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

describe("staff login limits", () => {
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
    expect(await attempt(user.email, user.password)).toBe("redirect:/inbox");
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
    expect(await attempt(user.email, user.password)).toBe("redirect:/inbox");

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

  it("a successful sign-in never counts towards the email+IP or email limits", async () => {
    fromIp("203.0.113.40");
    const user = await staffUser("success");
    for (let i = 0; i < 7; i += 1) expect(await attempt(user.email, user.password)).toBe("redirect:/inbox");
    const keys = loginLimitKeys(user.email, "203.0.113.40");
    expect(await bucketCount(keys.emailIp)).toBe(0);
    expect(await bucketCount(keys.email)).toBe(0);
    // Only the per-IP counter saw them.
    expect(await bucketCount(keys.ip)).toBe(7);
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
    expect(await attempt(user.email, user.password)).toBe("redirect:/inbox");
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
});
