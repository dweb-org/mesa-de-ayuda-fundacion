// Staff login against the local Supabase stack (npm run test:integration):
// the per-email and per-IP limits run before Supabase sees the password, and
// every refusal gets the same generic message. next/headers, next/navigation
// and the cookie-bound session client are replaced; Auth and hit_rate_limit
// are real.
import { createHash, randomBytes, randomUUID } from "node:crypto";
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

describe("staff login limits", () => {
  it("are 5 per 15 minutes per email and 20 per 15 minutes per IP", () => {
    expect(LOGIN_LIMITS).toEqual({
      perEmail: { limit: 5, windowSeconds: 900 },
      perIp: { limit: 20, windowSeconds: 900 },
    });
  });

  it("the right password signs in", async () => {
    fromIp("203.0.113.10");
    const user = await staffUser("ok");
    expect(await attempt(user.email, user.password)).toBe("redirect:/inbox");
  });

  it("after 5 attempts for one email, the 6th is refused before Supabase sees it, with the generic message", async () => {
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

    // The key holds a SHA-256 of the lowercased email, never the email itself.
    const { data } = await db.from("rate_limits").select("key").like("key", "login:%");
    const keys = (data ?? []).map((r) => r.key as string);
    const hash = createHash("sha256").update(user.email.toLowerCase()).digest("hex");
    expect(keys).toContain(`login:email:${hash}`);
    expect(keys).toContain(loginLimitKeys(user.email, "203.0.113.20").ip);
    for (const key of keys) {
      expect(key).not.toContain("@");
      expect(key).not.toContain("203.0.113");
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
});
