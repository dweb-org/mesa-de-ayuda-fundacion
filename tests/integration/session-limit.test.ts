// Session limits against the local Supabase stack (TASK-020, spec §5.5): a
// staff action needs this browser's signed staff_session_limit cookie on top
// of an aal2 staff session. next/headers cookies() is replaced by a map (as
// login.test.ts replaces headers()); Auth, RLS and the database are real.
import { randomUUID } from "node:crypto";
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
import { verifyCode } from "@/server/mfa-actions";
import { readSessionLimit, SESSION_COOKIE, SESSION_LIMITS, signSessionLimit } from "@/server/session-limit";
import { setStatus, staffCaller } from "@/server/staff";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { staffSession, type StaffSession } from "../helpers/staff-session";
import { totpCode } from "../helpers/totp";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const now = () => Math.floor(Date.now() / 1000);
let admin: StaffSession;
let ticketNumber: string;

function setCookie(value: string) {
  ctx.cookies.set(SESSION_COOKIE, { value, options: {} });
}

beforeAll(async () => {
  admin = await staffSession(db, { label: "limite", role: "admin", run });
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
  if (admin) {
    const { error: eventsError } = await db.from("ticket_events").delete().eq("actor", `staff:${admin.userId}`);
    if (eventsError) throw eventsError;
    // staff.user_id is ON DELETE RESTRICT: the staff row goes before the user.
    const { error: staffError } = await db.from("staff").delete().eq("user_id", admin.userId);
    if (staffError) throw staffError;
    const { error: userError } = await db.auth.admin.deleteUser(admin.userId);
    if (userError) throw userError;
  }
});

beforeEach(() => {
  ctx.cookies.clear();
});

describe("session limits on staff actions", () => {
  it("an admin at aal2 with a valid cookie can setStatus, and the cookie is re-signed", async () => {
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

  it("without the cookie the same session is forbidden", async () => {
    expect(await setStatus(admin.client, ticketNumber, "closed")).toEqual({ ok: false, error: "forbidden" });
    expect(await staffCaller(admin.client)).toBeNull();
  });

  it("an idle, too old, forged or other-user cookie is forbidden and is not re-signed", async () => {
    const other = randomUUID();
    const values = [
      signSessionLimit({ userId: admin.userId, loginAt: now() - 3600, lastAt: now() - SESSION_LIMITS.idleSeconds - 1 }),
      signSessionLimit({ userId: admin.userId, loginAt: now() - SESSION_LIMITS.maxSeconds - 1, lastAt: now() - 5 }),
      signSessionLimit({ userId: other, loginAt: now() - 60, lastAt: now() - 5 }),
      `${signSessionLimit({ userId: admin.userId, loginAt: now() - 60, lastAt: now() - 5 }).slice(0, -1)}0`,
      "garbage",
    ];
    for (const value of values) {
      setCookie(value);
      expect(await setStatus(admin.client, ticketNumber, "closed")).toEqual({ ok: false, error: "forbidden" });
      expect(ctx.cookies.get(SESSION_COOKIE)?.value).toBe(value);
    }
  });

  it("after sessions_valid_after = now(), a cookie with an earlier login time is forbidden", async () => {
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
});

/** A client signed in with the password only (aal1), as the browser's session. */
async function aal1(member: StaffSession): Promise<SupabaseClient> {
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error } = await client.auth.signInWithPassword({ email: member.email, password: member.password });
  if (error) throw error;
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

describe("the session-limit cookie at sign-in and sign-out", () => {
  let member: StaffSession;
  beforeAll(async () => {
    member = await staffSession(db, { label: "limite-entrada", role: "lector", run });
  }, 60_000);
  afterAll(async () => {
    if (!member) return;
    const { error: staffError } = await db.from("staff").delete().eq("user_id", member.userId);
    if (staffError) throw staffError;
    const { error: userError } = await db.auth.admin.deleteUser(member.userId);
    if (userError) throw userError;
  });

  it("an accepted code sets the cookie with the exact attributes, and staff actions then accept it", async () => {
    const client = await aal1(member);
    ctx.current = client;
    const before = Math.floor(Date.now() / 1000);
    const form = new FormData();
    // The helper used the current step's code directly against Supabase, not through the app.
    form.set("code", totpCode(member.factorSecret, Date.now() / 1000));
    let result = await act(() => verifyCode({ error: null }, form));
    if (result !== "redirect:/inbox") {
      form.set("code", totpCode(member.factorSecret, Date.now() / 1000 + 30));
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
    const check = readSessionLimit(stored?.value, member.userId, Math.floor(Date.now() / 1000));
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.loginAt).toBeGreaterThanOrEqual(before);
    expect(await staffCaller(client)).toEqual({ userId: member.userId, role: "lector" });
  });

  it("Cerrar sesión clears the cookie", async () => {
    setCookie(signSessionLimit({ userId: member.userId, loginAt: now() - 60, lastAt: now() - 5 }));
    ctx.current = await aal1(member);
    expect(await act(() => signOut())).toBe("redirect:/login");
    expect(ctx.cookies.has(SESSION_COOKIE)).toBe(false);
  });
});
