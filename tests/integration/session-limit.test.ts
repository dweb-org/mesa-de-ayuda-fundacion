// Session limits against the local Supabase stack (TASK-020, spec §5.5): a
// staff action needs this browser's signed staff_session_limit cookie on top
// of an aal2 staff session; a refused session is signed out (R25); and the
// code step needs fresh password proof (the login_pending cookie, R24), so a
// code alone never opens a new session. next/headers cookies() is replaced by
// a map (as login.test.ts replaces headers()); Auth, RLS and the database are
// real.
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  cookies: new Map<string, { value: string; options: Record<string, unknown> }>(),
  /** The session getSupabaseSession() returns (the browser's session cookie). */
  current: null as unknown,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (ctx.cookies.has(name) ? { name, value: ctx.cookies.get(name)?.value } : undefined),
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      if (options.maxAge === 0) ctx.cookies.delete(name);
      else ctx.cookies.set(name, { value, options });
    },
  }),
}));
vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/server/supabase-server", () => ({ getSupabaseSession: async () => ctx.current }));

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { signOut } from "@/server/auth-actions";
import { confirmFactor, startFactorSetup, verifyCode } from "@/server/mfa-actions";
import { LOGIN_PENDING_COOKIE, LOGIN_PENDING_MAX_AGE_SECONDS, signLoginPending } from "@/server/mfa-limit";
import { readSessionLimit, SESSION_COOKIE, SESSION_LIMITS, signSessionLimit } from "@/server/session-limit";
import { setStatus, staffCaller } from "@/server/staff";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { staffSession, type StaffSession } from "../helpers/staff-session";
import { totpCode } from "../helpers/totp";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const CODE_ERROR = "El código no es válido. Intenta de nuevo.";
const now = () => Math.floor(Date.now() / 1000);
const userIds: string[] = [];
let ticketNumber: string;

function setCookie(value: string) {
  ctx.cookies.set(SESSION_COOKIE, { value, options: {} });
}

/** The code-step proof signIn sets after a correct password (optionally expired). */
function setProof(userId: string, nowMs: number = Date.now()) {
  ctx.cookies.set(LOGIN_PENDING_COOKIE, { value: signLoginPending({ userId, keys: null }, nowMs), options: {} });
}

function newClient(headers?: Record<string, string>): SupabaseClient {
  return createClient(URL_, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: headers ? { headers } : undefined,
  });
}

async function member(label: string, role: "admin" | "lector" = "admin"): Promise<StaffSession> {
  const s = await staffSession(db, { label, role, run });
  userIds.push(s.userId);
  return s;
}

/** A client signed in with the password only (aal1), as the browser's session. */
async function aal1(email: string, password: string): Promise<SupabaseClient> {
  const client = newClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

/**
 * A client that sends this session's access token as is (no sign-out can
 * clear it on the client side), to observe the session at the database.
 */
async function rawTokenClient(client: SupabaseClient): Promise<SupabaseClient> {
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("no session");
  return newClient({ Authorization: `Bearer ${token}` });
}

async function ticketsVisible(raw: SupabaseClient): Promise<number> {
  const { data, error } = await raw.from("tickets").select("id").eq("number", ticketNumber);
  if (error) throw error;
  return (data ?? []).length;
}

async function act<T>(action: () => Promise<T>): Promise<T | string> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("redirect:")) return error.message;
    throw error;
  }
}

/** Enters the current step's code at the code step. */
async function enterCode(secret: string) {
  const form = new FormData();
  form.set("code", totpCode(secret, Date.now() / 1000));
  return act(() => verifyCode({ error: null }, form));
}

beforeAll(async () => {
  const { data, error } = await db
    .from("tickets")
    .insert({
      source: "reclutamiento",
      sender_kind: "candidate",
      sender_ref: `LIM-${run}`,
      contact_name: "Persona Prueba",
      contact_email: `persona.${run}@example.org`,
      category: "otro",
      subject: `Asunto ${run}`,
      status: "waiting_on_staff",
    })
    .select("number")
    .single();
  if (error) throw error;
  ticketNumber = data.number as string;
}, 60_000);

afterAll(async () => {
  const { error } = await db.from("tickets").delete().eq("sender_ref", `LIM-${run}`);
  if (error) throw error;
  if (userIds.length === 0) return;
  const { error: eventsError } = await db
    .from("ticket_events")
    .delete()
    .in(
      "actor",
      userIds.map((id) => `staff:${id}`),
    );
  if (eventsError) throw eventsError;
  // staff.user_id is ON DELETE RESTRICT: staff rows go before their users.
  const { error: staffError } = await db.from("staff").delete().in("user_id", userIds);
  if (staffError) throw staffError;
  for (const id of userIds) {
    const { error: userError } = await db.auth.admin.deleteUser(id);
    if (userError) throw userError;
  }
});

beforeEach(() => {
  ctx.cookies.clear();
  ctx.current = null;
});

const SLOW = { timeout: 30_000 };

describe("session limits on staff actions", SLOW, () => {
  it("an admin at aal2 with a valid cookie can setStatus, and the cookie is re-signed", async () => {
    const admin = await member("limite-ok");
    const loginAt = now() - 600;
    setCookie(signSessionLimit({ userId: admin.userId, loginAt, lastAt: now() - 120 }));
    expect(await setStatus(admin.client, ticketNumber, "resolved")).toEqual({ ok: true });
    const stored = ctx.cookies.get(SESSION_COOKIE);
    expect(stored?.options).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_LIMITS.maxSeconds,
    });
    // Same login time, new last activity.
    expect(readSessionLimit(stored?.value, admin.userId, now())).toEqual({ ok: true, loginAt });
    expect(JSON.parse(Buffer.from(String(stored?.value).split(".")[0], "base64url").toString("utf8")).a).toBeGreaterThanOrEqual(
      now() - 5,
    );
  });

  it("without the cookie: forbidden, and the session is signed out at the database (R25)", async () => {
    const admin = await member("limite-sin");
    const raw = await rawTokenClient(admin.client);
    // Control: the session reads the ticket through RLS before.
    expect(await ticketsVisible(raw)).toBe(1);
    expect(await setStatus(admin.client, ticketNumber, "closed")).toEqual({ ok: false, error: "forbidden" });
    // The same access token no longer passes is_staff(): its auth session is gone.
    expect(await ticketsVisible(raw)).toBe(0);
    expect(await staffCaller(admin.client)).toBeNull();
  });

  it("an idle, too old, forged or other-user cookie: forbidden, cookie cleared, session signed out (R25)", async () => {
    // Always another last character: a fixed "0" would leave 1 in 16 signatures valid.
    const forge = (cookie: string) => cookie.slice(0, -1) + (cookie.endsWith("0") ? "1" : "0");
    const values = (userId: string) => [
      signSessionLimit({ userId, loginAt: now() - 3600, lastAt: now() - SESSION_LIMITS.idleSeconds - 1 }),
      signSessionLimit({ userId, loginAt: now() - SESSION_LIMITS.maxSeconds - 1, lastAt: now() - 5 }),
      signSessionLimit({ userId: randomUUID(), loginAt: now() - 60, lastAt: now() - 5 }),
      forge(signSessionLimit({ userId, loginAt: now() - 60, lastAt: now() - 5 })),
      "garbage",
    ];
    for (let i = 0; i < 5; i += 1) {
      const admin = await member(`limite-mal${i}`);
      const raw = await rawTokenClient(admin.client);
      setCookie(values(admin.userId)[i]);
      expect(await setStatus(admin.client, ticketNumber, "closed")).toEqual({ ok: false, error: "forbidden" });
      expect(ctx.cookies.has(SESSION_COOKIE)).toBe(false);
      expect(await ticketsVisible(raw)).toBe(0);
    }
  });

  it("after sessions_valid_after = now(), a cookie with an earlier login time is forbidden", async () => {
    const admin = await member("limite-corte");
    setCookie(signSessionLimit({ userId: admin.userId, loginAt: now() - 60, lastAt: now() - 5 }));
    expect(await staffCaller(admin.client)).toEqual({ userId: admin.userId, role: "admin" });

    const { error } = await db
      .from("staff")
      .update({ sessions_valid_after: new Date().toISOString() })
      .eq("user_id", admin.userId);
    if (error) throw error;

    setCookie(signSessionLimit({ userId: admin.userId, loginAt: now() - 60, lastAt: now() - 5 }));
    expect(await setStatus(admin.client, ticketNumber, "closed")).toEqual({ ok: false, error: "forbidden" });
    expect(await staffCaller(admin.client)).toBeNull();
  });

  it("the app checks sessions_valid_after too: a cookie login time before it is refused and signed out", async () => {
    const admin = await member("limite-corte-app");
    // The cutoff lies before this auth session was created (is_staff() still
    // holds) but after the cookie's login time: only the app check refuses.
    const { error } = await db
      .from("staff")
      .update({ sessions_valid_after: new Date(Date.now() - 1800 * 1000).toISOString() })
      .eq("user_id", admin.userId);
    if (error) throw error;
    const raw = await rawTokenClient(admin.client);
    expect(await ticketsVisible(raw)).toBe(1);

    setCookie(signSessionLimit({ userId: admin.userId, loginAt: now() - 3600, lastAt: now() - 5 }));
    expect(await setStatus(admin.client, ticketNumber, "closed")).toEqual({ ok: false, error: "forbidden" });
    expect(ctx.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(await ticketsVisible(raw)).toBe(0);
  });
});

describe("the session-limit cookie at sign-in and sign-out", SLOW, () => {
  it("an accepted code with the password proof sets the cookie with the exact attributes and consumes the proof", async () => {
    const lector = await member("limite-entrada", "lector");
    const client = await aal1(lector.email, lector.password);
    ctx.current = client;
    const before = now();
    setProof(lector.userId);
    let result = await enterCode(lector.factorSecret);
    if (result !== "redirect:/inbox") {
      // Near a 30-second boundary: the next step's code (the proof is kept after a refused code).
      const form = new FormData();
      form.set("code", totpCode(lector.factorSecret, Date.now() / 1000 + 30));
      result = await act(() => verifyCode({ error: null }, form));
    }
    expect(result).toBe("redirect:/inbox");

    const stored = ctx.cookies.get(SESSION_COOKIE);
    expect(stored?.options).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 43200,
    });
    const check = readSessionLimit(stored?.value, lector.userId, now());
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.loginAt).toBeGreaterThanOrEqual(before);
    expect(ctx.cookies.has(LOGIN_PENDING_COOKIE)).toBe(false);
    expect(await staffCaller(client)).toEqual({ userId: lector.userId, role: "lector" });
  });

  it("Cerrar sesión clears the cookie", async () => {
    const lector = await member("limite-salida", "lector");
    setCookie(signSessionLimit({ userId: lector.userId, loginAt: now() - 60, lastAt: now() - 5 }));
    ctx.current = await aal1(lector.email, lector.password);
    expect(await act(() => signOut())).toBe("redirect:/login");
    expect(ctx.cookies.has(SESSION_COOKIE)).toBe(false);
  });
});

describe("the code step needs fresh password proof (R24)", SLOW, () => {
  const proofs = (userId: string) => ({
    missing: () => ctx.cookies.delete(LOGIN_PENDING_COOKIE),
    expired: () => setProof(userId, Date.now() - (LOGIN_PENDING_MAX_AGE_SECONDS + 1) * 1000),
    otherUser: () => setProof(randomUUID()),
  });

  it("verifyCode: a right code at aal1 without a valid proof is refused, the session signed out, no cookie set", async () => {
    const lector = await member("prueba-codigo", "lector");
    for (const [name, apply] of Object.entries(proofs(lector.userId))) {
      const client = await aal1(lector.email, lector.password);
      ctx.current = client;
      apply();
      const form = new FormData();
      form.set("code", totpCode(lector.factorSecret, Date.now() / 1000));
      const spy = vi.spyOn(client.auth.mfa, "challengeAndVerify");
      expect(await act(() => verifyCode({ error: null }, form)), name).toEqual({ error: CODE_ERROR });
      expect(spy, name).not.toHaveBeenCalled();
      expect((await client.auth.getSession()).data.session, name).toBeNull();
      expect(ctx.cookies.has(SESSION_COOKIE), name).toBe(false);
    }
  });

  it("startFactorSetup and confirmFactor without a valid proof are refused and signed out; with it, set-up starts", async () => {
    const email = `prueba-alta.${run}@example.org`;
    const password = randomBytes(18).toString("base64url");
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    const userId = data.user.id;
    userIds.push(userId);
    const { error: staffError } = await db.from("staff").insert({
      user_id: userId,
      role: "lector",
      display_name: "Prueba alta",
      mfa_setup_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    });
    if (staffError) throw staffError;

    for (const [name, apply] of Object.entries(proofs(userId))) {
      let client = await aal1(email, password);
      ctx.current = client;
      apply();
      expect(await startFactorSetup(), name).toEqual({ ok: false, error: "forbidden" });
      expect((await client.auth.getSession()).data.session, name).toBeNull();

      client = await aal1(email, password);
      ctx.current = client;
      apply();
      const form = new FormData();
      form.set("factorId", randomUUID());
      form.set("code", "123456");
      expect(await act(() => confirmFactor({ error: null }, form)), name).toEqual({ error: CODE_ERROR });
      expect((await client.auth.getSession()).data.session, name).toBeNull();
    }

    // Control: the same person with the proof may start setting up.
    ctx.current = await aal1(email, password);
    setProof(userId);
    const setup = await startFactorSetup();
    expect(setup.ok).toBe(true);
  });

  it("an old session whose session-limit cookie expired cannot get a new one by entering only a code", async () => {
    const lector = await member("prueba-vieja", "lector");
    ctx.current = lector.client;
    // Idle for over 30 minutes; no login_pending (no password entered).
    const expired = signSessionLimit({ userId: lector.userId, loginAt: now() - 3600, lastAt: now() - 1801 });
    setCookie(expired);
    const form = new FormData();
    form.set("code", totpCode(lector.factorSecret, Date.now() / 1000));
    expect(await act(() => verifyCode({ error: null }, form))).toEqual({ error: CODE_ERROR });
    expect(ctx.cookies.get(SESSION_COOKIE)?.value).toBe(expired);
    expect(await staffCaller(lector.client)).toBeNull();
  });
});
