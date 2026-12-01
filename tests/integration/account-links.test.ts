// Invite and password-reset links against the local Supabase stack (TASK-021,
// spec §5.4 and §5.5): the link page has no effect on GET, a link works once,
// the invite sets a password at aal1 and continues to the authenticator, the
// reset needs the two-factor code before the new password, and "forgot
// password" mails only an active member with a verified factor, always with
// the same message. next/headers, next/navigation, after(), Turnstile, the
// mailer and the cookie-bound session client are replaced; Auth, MFA,
// staff_member_status(), is_staff() and hit_rate_limit are real. No real
// email is sent: sendMail is a mock and the link is read from its text.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { staffSession, type StaffSession } from "../helpers/staff-session";
import { totpCode } from "../helpers/totp";

const ctx = vi.hoisted(() => ({
  headers: new Headers({ "x-forwarded-for": "192.0.2.50" }),
  /** The session getSupabaseSession() returns (the browser's session cookie). */
  current: null as unknown,
  cookies: new Map<string, { value: string; options: Record<string, unknown> }>(),
  /** Work scheduled with after(), run at once and awaited by settle(). */
  after: [] as Promise<unknown>[],
  mails: [] as { to: string; subject: string; text: string; html?: string }[],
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
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    ctx.after.push(Promise.resolve().then(task));
  },
}));
vi.mock("@/server/turnstile", () => ({ verifyTurnstile: async (token: unknown) => token === "token-de-prueba" }));
vi.mock("@/server/mail", () => ({
  sendMail: async (to: string, subject: string, text: string, html?: string) => {
    ctx.mails.push({ to, subject, text, html });
  },
}));
vi.mock("@/server/supabase-server", () => ({
  getSupabaseSession: async () => {
    if (!ctx.current) ctx.current = newClient();
    return ctx.current;
  },
}));

import LinkPage from "@/app/(staff)/cuenta/enlace/page";
import { redeemAccountLink, requestPasswordReset, setPassword } from "@/server/account-actions";
import { signIn } from "@/server/auth-actions";
import { accountLink, RESET_LIMITS, resetLimitKeys, sendAccountLink } from "@/server/account-links";
import { startFactorSetup, verifyCode } from "@/server/mfa-actions";
import { LOGIN_PENDING_COOKIE, RESET_MARKER_COOKIE } from "@/server/mfa-limit";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hitRateLimit } from "@/server/tickets";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const LINK_ERROR = "El enlace ya se usó o venció.";
const RESET_MESSAGE = "Si el correo corresponde a una cuenta, te enviamos un enlace.";
const PASSWORD_REFUSED = "No puedes cambiar la contraseña ahora. Abre de nuevo el enlace del correo o vuelve a entrar.";
const userIds: string[] = [];
const sessions: StaffSession[] = [];
// Each case makes many Auth round trips.
const SLOW = { timeout: 30_000 };

function newClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function act<T>(action: () => Promise<T>): Promise<T | string> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("redirect:")) return error.message;
    throw error;
  }
}

/** Runs the work scheduled with after() (the reset email goes out there). */
async function settle(): Promise<void> {
  while (ctx.after.length > 0) await Promise.all(ctx.after.splice(0));
}

/** The token and type of the account link in the last email. */
function lastLink(): { t: string; tipo: string } {
  const mail = ctx.mails.at(-1);
  const match = /\/cuenta\/enlace#t=([0-9a-f]+)&tipo=(invite|recovery)/.exec(mail?.text ?? "");
  if (!match) throw new Error("no account link in the last email");
  return { t: match[1], tipo: match[2] };
}

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const redeem = (link: { t: string; tipo: string }) => act(() => redeemAccountLink({ error: null }, form(link)));
const newPassword = (password: string) => act(() => setPassword({ error: null }, form({ password })));
const forgot = (email: string) =>
  act(() => requestPasswordReset({ message: null }, form({ email, "cf-turnstile-response": "token-de-prueba" })));

/** An invited person: the Auth user from an invite link, and an active staff row with an open window. */
async function invited(label: string): Promise<{ email: string; userId: string; link: { t: string; tipo: string } }> {
  const email = `${label}.${run}@example.org`;
  const { userId, mailed } = await sendAccountLink("invite", email, `Prueba ${label}`, "invite");
  userIds.push(userId);
  expect(mailed).toBe(true);
  const { error } = await db.from("staff").insert({
    user_id: userId,
    role: "lector",
    display_name: `Prueba ${label}`,
    invited_at: new Date().toISOString(),
    mfa_setup_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
  });
  if (error) throw error;
  return { email, userId, link: lastLink() };
}

const usedCodes = new Map<string, Set<string>>();
/** A right code not used before for `secret`: of the current, previous or next 30-second step. */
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

async function clearLimits() {
  const { error } = await db.from("rate_limits").delete().like("key", "login:%");
  if (error) throw error;
}

beforeAll(clearLimits);
beforeEach(() => {
  ctx.current = null;
  ctx.cookies.clear();
  ctx.mails.length = 0;
  ctx.after.length = 0;
  ctx.headers = new Headers({ "x-forwarded-for": `192.0.2.${Math.floor(Math.random() * 200) + 20}` });
});
afterAll(async () => {
  await clearLimits();
  const ids = [...userIds, ...sessions.map((s) => s.userId)];
  const { error: staffError } = await db.from("staff").delete().in("user_id", ids);
  if (staffError) throw staffError;
  for (const id of ids) {
    const { error } = await db.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

describe("accountLink", () => {
  it("points to soporte with the token and type in the fragment", () => {
    expect(accountLink("invite", "abc123")).toBe("http://localhost:3000/cuenta/enlace#t=abc123&tipo=invite");
    expect(accountLink("recovery", "abc123")).toBe("http://localhost:3000/cuenta/enlace#t=abc123&tipo=recovery");
  });
});

describe("invite link", SLOW, () => {
  it("is mailed to the person with the link in the fragment and never in a query", async () => {
    const person = await invited("inv-mail");
    expect(ctx.mails).toHaveLength(1);
    expect(ctx.mails[0].to).toBe(person.email);
    expect(ctx.mails[0].subject).toBe("Te invitaron a la mesa de ayuda de la Fundación");
    expect(ctx.mails[0].text).not.toMatch(/\?[^\s]*t=/);
    expect(person.link.tipo).toBe("invite");
  });

  it("an invite to an email with a confirmed account is refused", async () => {
    const email = `inv-dup.${run}@example.org`;
    const { data, error } = await db.auth.admin.createUser({ email, password: randomBytes(18).toString("base64url"), email_confirm: true });
    if (error) throw error;
    userIds.push(data.user.id);
    await expect(sendAccountLink("invite", email, "Otra", "invite")).rejects.toMatchObject({ reason: "email_exists" });
    expect(ctx.mails).toHaveLength(0);
  });

  it("a second invite to a person who has not used the first replaces it (same user, old link dead)", async () => {
    const person = await invited("inv-again");
    const again = await sendAccountLink("invite", person.email, "Prueba", "resend");
    expect(again.userId).toBe(person.userId);
    const second = lastLink();
    expect(second.t).not.toBe(person.link.t);
    expect(await redeem(person.link)).toEqual({ error: LINK_ERROR });
    expect(await redeem(second)).toBe("redirect:/cuenta/contrasena");
  });

  it("loading the link page does not use the link; Continuar does, once", async () => {
    const person = await invited("inv-page");
    // The page is rendered with no server-side effect (the token is in the fragment, read by the client).
    LinkPage();
    expect(await redeem(person.link)).toBe("redirect:/cuenta/contrasena");
    expect(ctx.cookies.has(LOGIN_PENDING_COOKIE)).toBe(true);

    ctx.current = null;
    ctx.cookies.clear();
    expect(await redeem(person.link)).toEqual({ error: LINK_ERROR });
  });

  it("refuses a malformed token or type without reaching Supabase", async () => {
    expect(await redeem({ t: "not-hex", tipo: "invite" })).toEqual({ error: LINK_ERROR });
    expect(await redeem({ t: "ab".repeat(28), tipo: "signup" })).toEqual({ error: LINK_ERROR });
    expect(await redeem({ t: "ab".repeat(28), tipo: "invite" })).toEqual({ error: LINK_ERROR });
  });

  it("then a password of 12 or more characters, then the authenticator", async () => {
    const person = await invited("inv-pass");
    expect(await redeem(person.link)).toBe("redirect:/cuenta/contrasena");
    expect(await newPassword("a".repeat(11))).toEqual({ error: "La contraseña debe tener entre 12 y 1024 caracteres." });
    expect(await newPassword("a".repeat(1025))).toEqual({ error: "La contraseña debe tener entre 12 y 1024 caracteres." });
    const password = randomBytes(12).toString("base64url");
    expect(await newPassword(password)).toBe("redirect:/cuenta/segundo-factor");
    // The code-step proof of the link is still there: the authenticator set-up opens.
    const setup = await startFactorSetup();
    expect(setup.ok).toBe(true);
    // The new password signs in.
    const { error } = await newClient().auth.signInWithPassword({ email: person.email, password });
    expect(error).toBeNull();
  });

  it("setPassword at aal1 without the link's proof is refused and the session signed out", async () => {
    const person = await invited("inv-noproof");
    expect(await redeem(person.link)).toBe("redirect:/cuenta/contrasena");
    const client = ctx.current as SupabaseClient;
    ctx.cookies.delete(LOGIN_PENDING_COOKIE);
    expect(await newPassword("b".repeat(16))).toEqual({ error: PASSWORD_REFUSED });
    // Without a proof the session is signed out.
    expect((await client.auth.getSession()).data.session).toBeNull();
  });

  it("a password sign-in does not let a member without a factor set a new password", async () => {
    const email = `sin-factor.${run}@example.org`;
    const password = randomBytes(18).toString("base64url");
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    userIds.push(data.user.id);
    const { error: staffError } = await db.from("staff").insert({
      user_id: data.user.id,
      role: "lector",
      display_name: "Prueba sin factor",
      mfa_setup_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    });
    if (staffError) throw staffError;
    const login = form({ email, password, "cf-turnstile-response": "token-de-prueba" });
    expect(await act(() => signIn({ error: null, email: "" }, login))).toBe("redirect:/cuenta/segundo-factor");
    expect(await newPassword("c".repeat(20))).toEqual({ error: PASSWORD_REFUSED });
    // The password is unchanged and the setup step is still open.
    expect((await newClient().auth.signInWithPassword({ email, password })).error).toBeNull();
    expect((await startFactorSetup()).ok).toBe(true);
  });

  it("a non-member who redeems a link is signed out with the same message", async () => {
    const email = `inv-nonmember.${run}@example.org`;
    const { userId } = await sendAccountLink("invite", email, "Prueba", "invite");
    userIds.push(userId);
    expect(await redeem(lastLink())).toEqual({ error: LINK_ERROR });
    expect((await (ctx.current as SupabaseClient).auth.getSession()).data.session).toBeNull();
    expect(ctx.cookies.has(LOGIN_PENDING_COOKIE)).toBe(false);
  });
});

describe("forgot password", SLOW, () => {
  let member: StaffSession;
  let removed: StaffSession;
  beforeAll(async () => {
    member = await staffSession(db, { label: "olvide-activo", role: "lector", run });
    removed = await staffSession(db, { label: "olvide-quitado", role: "lector", run });
    sessions.push(member, removed);
    const { error } = await db.from("staff").update({ removed_at: new Date().toISOString() }).eq("user_id", removed.userId);
    if (error) throw error;
  });

  it("the same message for everyone; a mail only for an active member with a verified factor", async () => {
    const person = await invited("olvide-invitado");
    ctx.mails.length = 0;
    for (const email of [`nadie.${run}@example.org`, removed.email, person.email]) {
      expect(await forgot(email)).toEqual({ message: RESET_MESSAGE });
      await settle();
    }
    expect(ctx.mails).toHaveLength(0);

    expect(await forgot(member.email.toUpperCase())).toEqual({ message: RESET_MESSAGE });
    await settle();
    expect(ctx.mails).toHaveLength(1);
    expect(ctx.mails[0].to).toBe(member.email);
    expect(ctx.mails[0].subject).toBe("Restablece tu contraseña de la mesa de ayuda");
    expect(lastLink().tipo).toBe("recovery");
  });

  it("a failed Turnstile check or a malformed email: the same message, nothing counted, no mail", async () => {
    const f = form({ email: member.email, "cf-turnstile-response": "mal" });
    expect(await act(() => requestPasswordReset({ message: null }, f))).toEqual({ message: RESET_MESSAGE });
    expect(await forgot("no-es-correo")).toEqual({ message: RESET_MESSAGE });
    await settle();
    expect(ctx.mails).toHaveLength(0);
    const ip = ctx.headers.get("x-forwarded-for") ?? "";
    expect(await bucketCount(resetLimitKeys(member.email, ip).ip)).toBe(0);
  });

  it("each request counts per email+IP and per IP", async () => {
    const ip = ctx.headers.get("x-forwarded-for") ?? "";
    await forgot(`nadie2.${run}@example.org`);
    await settle();
    const keys = resetLimitKeys(`nadie2.${run}@example.org`, ip);
    expect(await bucketCount(keys.emailIp)).toBe(1);
    expect(await bucketCount(keys.ip)).toBe(1);
    expect(keys.emailIp).not.toContain("nadie2");
  });

  it("after 5 requests per email+IP: the same message, no mail", async () => {
    const ip = ctx.headers.get("x-forwarded-for") ?? "";
    const keys = resetLimitKeys(member.email, ip);
    for (let i = 0; i < RESET_LIMITS.perEmailIp.limit; i++) {
      await hitRateLimit(keys.emailIp, RESET_LIMITS.perEmailIp.limit, RESET_LIMITS.perEmailIp.windowSeconds);
    }
    expect(await forgot(member.email)).toEqual({ message: RESET_MESSAGE });
    await settle();
    expect(ctx.mails).toHaveLength(0);
    expect(RESET_LIMITS.perEmailIp).toEqual({ limit: 5, windowSeconds: 900 });
  });

  it("after 3 requests per email in an hour from any IP: the same message, no mail (R28)", async () => {
    expect(RESET_LIMITS.perEmail).toEqual({ limit: 3, windowSeconds: 3600 });
    // Earlier tests in this file asked for this member's reset: start from a clean bucket.
    const emailKey = resetLimitKeys(member.email, "any").email;
    const { error } = await db.from("rate_limits").delete().eq("key", emailKey);
    if (error) throw error;
    for (let i = 0; i < 3; i++) {
      ctx.headers = new Headers({ "x-forwarded-for": `198.51.100.${10 + i}` });
      expect(await forgot(member.email)).toEqual({ message: RESET_MESSAGE });
      await settle();
    }
    expect(ctx.mails).toHaveLength(3);
    ctx.headers = new Headers({ "x-forwarded-for": "198.51.100.99" });
    expect(await forgot(member.email.toUpperCase())).toEqual({ message: RESET_MESSAGE });
    await settle();
    expect(ctx.mails).toHaveLength(3);
    // Every request from any IP was counted under the one email key.
    expect(await bucketCount(emailKey)).toBeGreaterThanOrEqual(3);
    expect(emailKey).not.toContain("olvide");
  });

  it("after 20 requests per IP: the same message, no mail", async () => {
    const ip = ctx.headers.get("x-forwarded-for") ?? "";
    for (let i = 0; i < RESET_LIMITS.perIp.limit; i++) await forgot(`otro${i}.${run}@example.org`);
    await settle();
    expect(await forgot(member.email)).toEqual({ message: RESET_MESSAGE });
    await settle();
    expect(ctx.mails).toHaveLength(0);
    expect(await bucketCount(resetLimitKeys(member.email, ip).emailIp)).toBe(0);
    expect(RESET_LIMITS.perIp).toEqual({ limit: 20, windowSeconds: 900 });
  });
});

describe("password reset link", SLOW, () => {
  it("needs the two-factor code before the new password; then the old password and other sessions stop working", async () => {
    const member = await staffSession(db, { label: "reset", role: "admin", run });
    sessions.push(member);
    expect(await forgot(member.email)).toEqual({ message: RESET_MESSAGE });
    await settle();
    const link = lastLink();
    expect(link.tipo).toBe("recovery");

    // A new browser.
    ctx.current = null;
    expect(await redeem(link)).toBe("redirect:/cuenta/segundo-factor?siguiente=contrasena");
    const browser = ctx.current as SupabaseClient;
    expect((await browser.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel).toBe("aal1");

    // The member's own aal2 session (made by staffSession) reads as staff before the reset.
    expect((await member.client.rpc("is_staff")).data).toBe(true);
    // Another device, signed in before the reset.
    const other = newClient();
    expect((await other.auth.signInWithPassword({ email: member.email, password: member.password })).error).toBeNull();

    // At aal1 the password is not changed, and the session stays for the code.
    const password = randomBytes(15).toString("base64url");
    expect(await newPassword(password)).toEqual({ error: PASSWORD_REFUSED });
    expect((await browser.auth.getSession()).data.session).not.toBeNull();
    expect((await other.auth.refreshSession()).error).toBeNull();

    const code = form({ code: freshCode(member.factorSecret), siguiente: "contrasena" });
    expect(await act(() => verifyCode({ error: null }, code))).toBe("redirect:/cuenta/contrasena");
    expect(await newPassword(password)).toBe("redirect:/inbox");
    // The reset marker opens one change only (R32).
    expect(ctx.cookies.has(RESET_MARKER_COOKIE)).toBe(false);
    expect(await newPassword(randomBytes(15).toString("base64url"))).toEqual({ error: PASSWORD_REFUSED });

    const old = await newClient().auth.signInWithPassword({ email: member.email, password: member.password });
    expect(old.error).not.toBeNull();
    const fresh = await newClient().auth.signInWithPassword({ email: member.email, password });
    expect(fresh.error).toBeNull();
    // The member's other sessions (signed in before the reset) are signed out:
    // the session rows are gone, so even an unexpired access token stops
    // passing is_staff() (Supabase alone would only revoke refresh tokens).
    expect((await member.client.rpc("is_staff")).data).toBe(false);
    expect((await other.auth.refreshSession()).error).not.toBeNull();
    expect((await member.client.auth.refreshSession()).error).not.toBeNull();
    // This browser keeps its session.
    expect((await browser.auth.getSession()).data.session).not.toBeNull();
  });

  it("the same link does not work twice", async () => {
    const member = await staffSession(db, { label: "reset-twice", role: "lector", run });
    sessions.push(member);
    await forgot(member.email);
    await settle();
    const link = lastLink();
    expect(await redeem(link)).toBe("redirect:/cuenta/segundo-factor?siguiente=contrasena");
    ctx.current = null;
    ctx.cookies.clear();
    expect(await redeem(link)).toEqual({ error: LINK_ERROR });
  });
});

describe("fix round 1 (R30, R31, R32)", SLOW, () => {
  it("R30: a reset link issued before a factor reset is refused; no proof, no password change", async () => {
    const member = await staffSession(db, { label: "r30", role: "lector", run });
    sessions.push(member);
    await forgot(member.email);
    await settle();
    const link = lastLink();
    // The admin's "Restablecer segundo factor", as Task 7 will do it.
    const { data: factors, error: listError } = await db.auth.admin.mfa.listFactors({ userId: member.userId });
    if (listError) throw listError;
    for (const f of factors.factors) {
      const { error } = await db.auth.admin.mfa.deleteFactor({ userId: member.userId, id: f.id });
      if (error) throw error;
    }
    await new Promise((r) => setTimeout(r, 20));
    const { error } = await db
      .from("staff")
      .update({
        mfa_setup_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
        sessions_valid_after: new Date().toISOString(),
      })
      .eq("user_id", member.userId);
    if (error) throw error;

    ctx.current = null;
    expect(await redeem(link)).toEqual({ error: LINK_ERROR });
    expect(ctx.cookies.has(LOGIN_PENDING_COOKIE)).toBe(false);
    expect((await (ctx.current as SupabaseClient).auth.getSession()).data.session).toBeNull();
    expect(await newPassword("d".repeat(20))).toEqual({ error: PASSWORD_REFUSED });
    expect((await startFactorSetup()).ok).toBe(false);
    // The old password still works (nothing was changed).
    expect((await newClient().auth.signInWithPassword({ email: member.email, password: member.password })).error).toBeNull();
  });

  it("R31: a resend to a confirmed user is a recovery link with the invitation wording, and asks for the password first", async () => {
    const email = `r31.${run}@example.org`;
    const { data, error } = await db.auth.admin.createUser({ email, password: randomBytes(18).toString("base64url"), email_confirm: true });
    if (error) throw error;
    userIds.push(data.user.id);
    const { error: staffError } = await db.from("staff").insert({
      user_id: data.user.id,
      role: "lector",
      display_name: "Prueba r31",
      mfa_setup_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    });
    if (staffError) throw staffError;
    const sent = await sendAccountLink("recovery", email, "Ana", "resend");
    expect(sent).toEqual({ userId: data.user.id, mailed: true });
    expect(ctx.mails[0].subject).toBe("Te invitaron a la mesa de ayuda de la Fundación");
    expect(ctx.mails[0].text).toContain("Hola, Ana:");
    expect(lastLink().tipo).toBe("recovery");
    expect(await redeem(lastLink())).toBe("redirect:/cuenta/contrasena");
    // A purpose that does not allow the type generates nothing.
    await expect(sendAccountLink("invite", email, "Ana", "reset")).rejects.toMatchObject({ reason: "failed" });
    await expect(sendAccountLink("recovery", email, "Ana", "invite")).rejects.toMatchObject({ reason: "failed" });
    expect(ctx.mails).toHaveLength(1);
  });

  it("R32: a normal password and code sign-in cannot set a password, even with siguiente=contrasena", async () => {
    const member = await staffSession(db, { label: "r32", role: "admin", run });
    sessions.push(member);
    const login = form({ email: member.email, password: member.password, "cf-turnstile-response": "token-de-prueba" });
    expect(await act(() => signIn({ error: null, email: "" }, login))).toBe("redirect:/cuenta/segundo-factor");
    const code = form({ code: freshCode(member.factorSecret), siguiente: "contrasena" });
    expect(await act(() => verifyCode({ error: null }, code))).toBe("redirect:/inbox");
    expect(ctx.cookies.has(RESET_MARKER_COOKIE)).toBe(false);
    expect(await newPassword(randomBytes(15).toString("base64url"))).toEqual({ error: PASSWORD_REFUSED });
    // The session stays (a valid staff session), and the old password still works.
    expect((await (ctx.current as SupabaseClient).auth.getSession()).data.session).not.toBeNull();
    expect((await newClient().auth.signInWithPassword({ email: member.email, password: member.password })).error).toBeNull();
  });
});
