// Two-factor sign-in against the local Supabase stack (TASK-019, spec §5.5):
// setting up the authenticator inside the setup window, entering the code,
// the 5-failed-codes limit, and refusing non-members and factors outside the
// window (R20). next/headers, next/navigation, Turnstile and the cookie-bound
// session client are replaced; Auth, MFA, staff_member_status() and
// hit_rate_limit are real.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { staffSession, type StaffSession } from "../helpers/staff-session";
import { totpCode } from "../helpers/totp";

const ctx = vi.hoisted(() => ({
  headers: new Headers({ "x-forwarded-for": "192.0.2.10" }),
  /** The session getSupabaseSession() returns (the browser's session cookie). */
  current: null as unknown,
  cookies: new Map<string, { value: string; options: Record<string, unknown> }>(),
}));
vi.mock("next/headers", () => ({
  headers: async () => ctx.headers,
  cookies: async () => ({
    get: (name: string) => (ctx.cookies.has(name) ? { name, value: ctx.cookies.get(name)?.value } : undefined),
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      if (options.maxAge === 0) ctx.cookies.delete(name);
      else ctx.cookies.set(name, { value, options });
    },
    delete: (name: string) => ctx.cookies.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/server/turnstile", () => ({ verifyTurnstile: async () => true }));
vi.mock("@/server/supabase-server", () => ({
  getSupabaseSession: async () => {
    if (!ctx.current) ctx.current = newClient();
    return ctx.current;
  },
}));

import { signIn } from "@/server/auth-actions";
import { loginLimitKeys } from "@/server/login-limit";
import { confirmFactor, startFactorSetup, verifyCode } from "@/server/mfa-actions";
import { LOGIN_PENDING_COOKIE, MFA_LIMIT, MFA_USED_WINDOW_SECONDS, mfaKey, mfaUsedKey, signLoginPending } from "@/server/mfa-limit";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hitRateLimit } from "@/server/tickets";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const LOGIN_ERROR = "Correo o contraseña incorrectos.";
const CODE_ERROR = "El código no es válido. Intenta de nuevo.";
const userIds: string[] = [];

function newClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

const hours = (h: number) => new Date(Date.now() + h * 3600 * 1000).toISOString();

/** A user with a password; with `staff`, an active row whose setup window ends at `setupUntil`. */
async function user(label: string, staff: { setupUntil: string | null } | null) {
  const email = `${label}.${run}@example.org`;
  const password = randomBytes(18).toString("base64url");
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  userIds.push(data.user.id);
  if (staff) {
    const { error: staffError } = await db.from("staff").insert({
      user_id: data.user.id,
      role: "lector",
      display_name: `Prueba ${label}`,
      mfa_setup_until: staff.setupUntil,
    });
    if (staffError) throw staffError;
  }
  return { email, password, userId: data.user.id };
}

/**
 * The code-step proof signIn sets after a correct password (R24, TASK-020),
 * without login slots: for sessions these tests sign in directly.
 */
function passwordProof(userId: string) {
  ctx.cookies.set(LOGIN_PENDING_COOKIE, { value: signLoginPending({ userId, keys: null }), options: {} });
}

/** A client signed in with the password only (aal1), used as the browser's session, with its code-step proof. */
async function aal1(email: string, password: string): Promise<SupabaseClient> {
  const client = newClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  passwordProof(data.user.id);
  ctx.current = client;
  return client;
}

async function act<T>(action: () => Promise<T>): Promise<T | string> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("redirect:")) return error.message;
    throw error;
  }
}

function codeForm(code: string, extra: Record<string, string> = {}): FormData {
  const f = new FormData();
  f.set("code", code);
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
}

let wrongSeq = 0;
/**
 * A 6-digit code that is not valid for `secret` in any nearby 30-second step,
 * different on every call (codes are single-use: a repeated wrong code would
 * be refused as used, not as wrong).
 */
function wrongCode(secret: string): string {
  const now = Date.now() / 1000;
  const valid = new Set([-60, -30, 0, 30, 60].map((d) => totpCode(secret, now + d)));
  for (;;) {
    const code = String(wrongSeq++).padStart(6, "0");
    if (!valid.has(code)) return code;
  }
}

const usedCodes = new Map<string, Set<string>>();
/** A right code not used before for `secret`: of the previous, current or next 30-second step. */
function freshCode(secret: string): string {
  const used = usedCodes.get(secret) ?? new Set<string>();
  usedCodes.set(secret, used);
  const now = Date.now() / 1000;
  for (const offset of [0, -30, 30]) {
    const code = totpCode(secret, now + offset);
    if (!used.has(code)) {
      used.add(code);
      return code;
    }
  }
  throw new Error("no unused code in the accepted steps");
}

async function bucketCount(key: string): Promise<number> {
  const { data, error } = await db.from("rate_limits").select("count").eq("key", key);
  if (error) throw error;
  return (data ?? []).reduce((sum, r) => sum + (r.count as number), 0);
}

async function aalOf(client: SupabaseClient): Promise<string | null> {
  const { data } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
  return data?.currentLevel ?? null;
}

async function clearLoginLimits() {
  const { error } = await db.from("rate_limits").delete().like("key", "login:%");
  if (error) throw error;
}

const sessions: StaffSession[] = [];
// Each case makes many Auth round trips (sign-in, enrol, challenge, verify).
const SLOW = { timeout: 20_000 };

beforeAll(clearLoginLimits);
beforeEach(() => {
  ctx.current = null;
  ctx.cookies.clear();
});
afterAll(async () => {
  await clearLoginLimits();
  const ids = [...userIds, ...sessions.map((s) => s.userId)];
  const { error: staffError } = await db.from("staff").delete().in("user_id", ids);
  if (staffError) throw staffError;
  for (const id of ids) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

describe("setting up the authenticator", SLOW, () => {
  it("inside the setup window: QR and secret, one code, then aal2, /inbox and the login slots refunded", async () => {
    const u = await user("setup", { setupUntil: hours(72) });
    const ip = "192.0.2.10";
    const keys = loginLimitKeys(u.email, ip);
    const f = new FormData();
    f.set("email", u.email);
    f.set("password", u.password);
    f.set("cf-turnstile-response", "token-de-prueba");
    expect(await act(() => signIn({ error: null, email: "" }, f))).toBe("redirect:/cuenta/segundo-factor");
    expect(await bucketCount(keys.emailIp)).toBe(1);
    const client = ctx.current as SupabaseClient;
    expect(await aalOf(client)).toBe("aal1");

    const setup = await startFactorSetup();
    if (!setup.ok) throw new Error(`setup refused: ${setup.error}`);
    expect(setup.qrSvg.startsWith("<svg")).toBe(true);
    expect(setup.secret).toMatch(/^[A-Z2-7]+=*$/);

    // A wrong code first: refused, counted once.
    const wrong = new FormData();
    wrong.set("factorId", setup.factorId);
    wrong.set("code", wrongCode(setup.secret));
    expect(await act(() => confirmFactor({ error: null }, wrong))).toEqual({ error: CODE_ERROR });
    expect(await bucketCount(mfaKey(u.userId))).toBe(1);

    const right = new FormData();
    right.set("factorId", setup.factorId);
    right.set("code", totpCode(setup.secret));
    expect(await act(() => confirmFactor({ error: null }, right))).toBe("redirect:/inbox");
    expect(await aalOf(client)).toBe("aal2");
    expect((await client.rpc("is_staff")).data).toBe(true);
    // Refunded: the login slots and the accepted code's slot; the wrong code still counts.
    expect(await bucketCount(keys.emailIp)).toBe(0);
    expect(await bucketCount(keys.email)).toBe(0);
    expect(await bucketCount(mfaKey(u.userId))).toBe(1);
    expect(ctx.cookies.has("login_pending")).toBe(false);
  });

  it("is refused when the setup window is closed", async () => {
    const u = await user("closed", { setupUntil: hours(-1) });
    await aal1(u.email, u.password);
    expect(await startFactorSetup()).toEqual({ ok: false, error: "forbidden" });
  });

  it("is refused for a non-member at aal1, who is signed out", async () => {
    const u = await user("nonmember", null);
    const client = await aal1(u.email, u.password);
    expect(await startFactorSetup()).toEqual({ ok: false, error: "forbidden" });
    expect((await client.auth.getSession()).data.session).toBeNull();
  });

  it("confirmFactor refuses a factor id that is not the caller's pending factor", async () => {
    const u = await user("otherfactor", { setupUntil: hours(72) });
    await aal1(u.email, u.password);
    const f = new FormData();
    f.set("factorId", randomUUID());
    f.set("code", "123456");
    expect(await act(() => confirmFactor({ error: null }, f))).toEqual({ error: CODE_ERROR });
  });
});

describe("entering the code", SLOW, () => {
  let member: StaffSession;
  beforeAll(async () => {
    member = await staffSession(db, { label: "mfa-code", role: "lector", run });
    sessions.push(member);
  });

  it("a right code at aal1 reaches aal2 and /inbox; with siguiente=contrasena it goes to /cuenta/contrasena", async () => {
    const client = await aal1(member.email, member.password);
    expect(await aalOf(client)).toBe("aal1");
    expect(await act(() => verifyCode({ error: null }, codeForm(freshCode(member.factorSecret))))).toBe("redirect:/inbox");
    expect(await aalOf(client)).toBe("aal2");

    ctx.current = member.client;
    passwordProof(member.userId);
    expect(
      await act(() =>
        verifyCode({ error: null }, codeForm(freshCode(member.factorSecret), { siguiente: "contrasena" })),
      ),
    ).toBe("redirect:/cuenta/contrasena");
    // Any other value is ignored.
    passwordProof(member.userId);
    expect(
      await act(() => verifyCode({ error: null }, codeForm(freshCode(member.factorSecret), { siguiente: "//evil" }))),
    ).toBe("redirect:/inbox");
  });

  it("a malformed code is refused without counting", async () => {
    ctx.current = member.client;
    passwordProof(member.userId);
    const before = await bucketCount(mfaKey(member.userId));
    expect(await act(() => verifyCode({ error: null }, codeForm("12345a")))).toEqual({ error: CODE_ERROR });
    expect(await bucketCount(mfaKey(member.userId))).toBe(before);
  });

  it("5 wrong codes, then the right one within 15 minutes is refused with the same message", async () => {
    // Its own member, so the right code below has never been used (it is
    // refused by the limit, not as a replay).
    const limited = await staffSession(db, { label: "mfa-limit", role: "lector", run });
    sessions.push(limited);
    ctx.current = limited.client;
    passwordProof(limited.userId);
    for (let i = 0; i < 5; i += 1) {
      expect(await act(() => verifyCode({ error: null }, codeForm(wrongCode(limited.factorSecret))))).toEqual({
        error: CODE_ERROR,
      });
    }
    expect(await bucketCount(mfaKey(limited.userId))).toBe(5);
    const spy = vi.spyOn(limited.client.auth.mfa, "challengeAndVerify");
    const right = freshCode(limited.factorSecret);
    expect(await act(() => verifyCode({ error: null }, codeForm(right)))).toEqual({ error: CODE_ERROR });
    expect(spy).not.toHaveBeenCalled();
  });

  it("a code is accepted once: the same code in another browser is refused before Supabase and spends no failure slot", async () => {
    const once = await staffSession(db, { label: "mfa-once", role: "lector", run });
    sessions.push(once);
    const code = freshCode(once.factorSecret);
    await aal1(once.email, once.password);
    expect(await act(() => verifyCode({ error: null }, codeForm(code)))).toBe("redirect:/inbox");

    const other = await aal1(once.email, once.password);
    const spy = vi.spyOn(other.auth.mfa, "challengeAndVerify");
    const before = await bucketCount(mfaKey(once.userId));
    expect(await act(() => verifyCode({ error: null }, codeForm(code)))).toEqual({ error: CODE_ERROR });
    expect(spy).not.toHaveBeenCalled();
    expect(await aalOf(other)).toBe("aal1");
    expect(await bucketCount(mfaKey(once.userId))).toBe(before);
    // A replay in parallel: still at most one use per code.
    const third = freshCode(once.factorSecret);
    const results = await Promise.all([0, 1, 2].map(() => act(() => verifyCode({ error: null }, codeForm(third)))));
    expect(results.filter((r) => r === "redirect:/inbox")).toHaveLength(1);
  });

  it("a code used in the previous rate-limit window is still refused (fixed-window boundary)", async () => {
    const edge = await staffSession(db, { label: "mfa-edge", role: "lector", run });
    sessions.push(edge);
    const code = freshCode(edge.factorSecret);
    // As if the code had been used just before the current 90-second window began.
    const windowStart = Math.floor(Date.now() / 1000 / MFA_USED_WINDOW_SECONDS) * MFA_USED_WINDOW_SECONDS;
    const { error } = await db.from("rate_limits").insert({
      key: mfaUsedKey(edge.userId, code),
      window_start: new Date((windowStart - MFA_USED_WINDOW_SECONDS) * 1000).toISOString(),
      count: 1,
    });
    if (error) throw error;
    const client = await aal1(edge.email, edge.password);
    const spy = vi.spyOn(client.auth.mfa, "challengeAndVerify");
    expect(await act(() => verifyCode({ error: null }, codeForm(code)))).toEqual({ error: CODE_ERROR });
    expect(spy).not.toHaveBeenCalled();
  });

  it("parallel codes cannot get past the limit: at most 5 reach Supabase", async () => {
    const other = await staffSession(db, { label: "mfa-burst", role: "lector", run });
    sessions.push(other);
    const spy = vi.spyOn(other.client.auth.mfa, "challengeAndVerify");
    ctx.current = other.client;
    passwordProof(other.userId);
    // 2 earlier failures, so 3 slots are left; 10 codes race for them.
    for (let i = 0; i < 2; i += 1) await hitRateLimit(mfaKey(other.userId), 1000, MFA_LIMIT.windowSeconds);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => act(() => verifyCode({ error: null }, codeForm(wrongCode(other.factorSecret))))),
    );
    for (const r of results) expect(r).toEqual({ error: CODE_ERROR });
    expect(spy.mock.calls.length).toBe(3);
  });

  it("a removed member is refused and signed out", async () => {
    const removed = await staffSession(db, { label: "mfa-removed", role: "lector", run });
    sessions.push(removed);
    const client = await aal1(removed.email, removed.password);
    const { error } = await db.from("staff").update({ removed_at: new Date().toISOString() }).eq("user_id", removed.userId);
    if (error) throw error;
    expect(await act(() => verifyCode({ error: null }, codeForm(totpCode(removed.factorSecret))))).toEqual({
      error: CODE_ERROR,
    });
    expect((await client.auth.getSession()).data.session).toBeNull();
  });
});

describe("a factor outside the setup window (R20)", SLOW, () => {
  it("gets the generic message at sign-in and at every step, and the session is signed out", async () => {
    const stale = await staffSession(db, { label: "mfa-stale", role: "lector", run });
    sessions.push(stale);
    // The window moves to start after the factor was created, and is open:
    // is_staff() would never count this factor, so the member must not loop
    // between "enter code" and a refusal; the admin resets the factor.
    const { error } = await db.from("staff").update({ mfa_setup_until: hours(73) }).eq("user_id", stale.userId);
    if (error) throw error;

    ctx.current = newClient();
    const f = new FormData();
    f.set("email", stale.email);
    f.set("password", stale.password);
    f.set("cf-turnstile-response", "token-de-prueba");
    expect(await act(() => signIn({ error: null, email: "" }, f))).toEqual({ error: LOGIN_ERROR, email: stale.email });
    expect((await (ctx.current as SupabaseClient).auth.getSession()).data.session).toBeNull();

    let client = await aal1(stale.email, stale.password);
    expect(await startFactorSetup()).toEqual({ ok: false, error: "forbidden" });
    expect((await client.auth.getSession()).data.session).toBeNull();

    client = await aal1(stale.email, stale.password);
    expect(await act(() => verifyCode({ error: null }, codeForm(totpCode(stale.factorSecret))))).toEqual({
      error: CODE_ERROR,
    });
    expect((await client.auth.getSession()).data.session).toBeNull();
  });
});

describe("the pending login slots", SLOW, () => {
  it("are refunded only for the user the login_pending cookie names", async () => {
    const a = await user("pending-a", { setupUntil: hours(72) });
    const keys = loginLimitKeys(a.email, "192.0.2.10");
    const f = new FormData();
    f.set("email", a.email);
    f.set("password", a.password);
    f.set("cf-turnstile-response", "token-de-prueba");
    expect(await act(() => signIn({ error: null, email: "" }, f))).toBe("redirect:/cuenta/segundo-factor");
    expect(ctx.cookies.has("login_pending")).toBe(true);

    // Another member tries a code step in a browser holding A's cookie: since
    // R24 (TASK-020) the cookie is also the code-step proof, so B is refused
    // and signed out, and A's slots stay counted.
    const b = await staffSession(db, { label: "pending-b", role: "lector", run });
    sessions.push(b);
    ctx.current = b.client;
    expect(await act(() => verifyCode({ error: null }, codeForm(totpCode(b.factorSecret))))).toEqual({
      error: CODE_ERROR,
    });
    expect((await b.client.auth.getSession()).data.session).toBeNull();
    expect(await bucketCount(keys.emailIp)).toBe(1);
    expect(await bucketCount(keys.email)).toBe(1);
    expect(ctx.cookies.has("login_pending")).toBe(true);
  });
});
