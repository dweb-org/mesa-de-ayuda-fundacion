// The Equipo screen against the local Supabase stack (TASK-022, spec §5.3,
// APR-007 and APR-008): listTeam and the five actions with real Auth users,
// each called with the caller's own session; staff_team_action() does the
// database part (cutoff, window, guards, audit) in one transaction. No real
// email is sent: sendMail is a mock and links are read from its text.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  /** The session getSupabaseSession() returns (the browser's session cookie). */
  current: null as unknown,
  mails: [] as { to: string; subject: string; text: string }[],
  /** When set, the next sendMail call throws (a mail failure). */
  failNextMail: false,
}));
vi.mock("next/headers", async () => {
  // staffCaller() reads the session-limit cookie (TASK-020); each staffSession() gets a valid one.
  const { staffSessionCookies } = await import("../helpers/staff-session");
  return {
    cookies: async () => staffSessionCookies(),
    headers: async () => new Headers({ "x-forwarded-for": "192.0.2.77" }),
  };
});
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("@/server/mail", () => ({
  sendMail: async (to: string, subject: string, text: string) => {
    if (ctx.failNextMail) {
      ctx.failNextMail = false;
      throw new Error("smtp down");
    }
    ctx.mails.push({ to, subject, text });
  },
}));
vi.mock("@/server/supabase-server", () => ({
  getSupabaseSession: async () => ctx.current,
}));

import { redeemAccountLink } from "@/server/account-actions";
import { sendResetIfMember } from "@/server/account-links";
import { staffCaller, staffReply } from "@/server/staff";
import { requireAdminSession } from "@/server/staff-pages";
import { getTicket } from "@/server/staff-queries";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { inviteMember, listTeam, removeMember, resendInvite, resetFactor, restoreMember } from "@/server/team";
import * as teamActions from "@/server/team-actions";
import { hashToken } from "@/server/tokens";
import { teamErrorMessage } from "@/app/(staff)/equipo/member-actions";
import { staffSession, type StaffSession } from "../helpers/staff-session";
import { totpCode } from "../helpers/totp";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const SLOW = { timeout: 30_000 };
const INVITE_SUBJECT = "Te invitaron a la mesa de ayuda de la Fundación";
const NOTICE_SUBJECT = "Se restableció tu verificación en dos pasos";
const forbidden = { ok: false, error: "forbidden" };
const userIds: string[] = [];
const sessions: StaffSession[] = [];

let admin: StaffSession;
let lector: StaffSession;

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

/** The token and type of the account link in the last email. */
function lastLink(): { t: string; tipo: "invite" | "recovery" } {
  const match = /\/cuenta\/enlace#t=([0-9a-f]+)&tipo=(invite|recovery)/.exec(ctx.mails.at(-1)?.text ?? "");
  if (!match) throw new Error("no account link in the last email");
  return { t: match[1], tipo: match[2] as "invite" | "recovery" };
}

async function staffRow(userId: string) {
  const { data, error } = await db.from("staff").select("*").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data as {
    role: string;
    display_name: string;
    invited_at: string | null;
    removed_at: string | null;
    mfa_setup_until: string | null;
    sessions_valid_after: string | null;
  } | null;
}

async function audit(target: string): Promise<{ action: string; actor_user_id: string }[]> {
  const { data, error } = await db
    .from("staff_audit")
    .select("action, actor_user_id")
    .eq("target_user_id", target)
    .order("at");
  if (error) throw error;
  return data;
}

/** As admin: invites a new lector and returns their user id and email. */
async function invite(label: string, role: "admin" | "lector" = "lector") {
  const email = `${label}.${run}@example.org`;
  ctx.current = admin.client;
  const result = await inviteMember(admin.client, { name: `Prueba ${label}`, email, role });
  if (!result.ok) throw new Error(`invite failed: ${result.error}`);
  const { data, error } = await db.from("staff_audit").select("target_user_id").eq("action", "invite").order("at", { ascending: false }).limit(1);
  if (error) throw error;
  const userId = data[0].target_user_id as string;
  userIds.push(userId);
  return { email, userId, result };
}

/** A fresh password + TOTP sign-in (aal2) of a member. */
async function signInAgain(member: StaffSession): Promise<SupabaseClient> {
  const client = newClient();
  const { error } = await client.auth.signInWithPassword({ email: member.email, password: member.password });
  if (error) throw error;
  const { data } = await client.auth.mfa.listFactors();
  const factor = data?.totp[0];
  if (!factor) throw new Error("no factor");
  let { error: verifyError } = await client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: totpCode(member.factorSecret, Date.now() / 1000) });
  if (verifyError) ({ error: verifyError } = await client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: totpCode(member.factorSecret, Date.now() / 1000 + 30) }));
  if (verifyError) throw verifyError;
  return client;
}

beforeAll(async () => {
  admin = await staffSession(db, { label: "eq-admin", role: "admin", run });
  lector = await staffSession(db, { label: "eq-lector", role: "lector", run });
  sessions.push(admin, lector);
}, 60_000);

beforeEach(() => {
  ctx.mails.length = 0;
  ctx.failNextMail = false;
  ctx.current = admin.client;
});

afterAll(async () => {
  const ids = [...userIds, ...sessions.map((s) => s.userId)];
  const { error: auditError } = await db.from("staff_audit").delete().in("target_user_id", ids);
  if (auditError) throw auditError;
  const { error: staffError } = await db.from("staff").delete().in("user_id", ids);
  if (staffError) throw staffError;
  for (const id of ids) await db.auth.admin.deleteUser(id);
});

describe("inviteMember", SLOW, () => {
  it("creates the user, a lector row with a 72-hour window, one mail and one audit row", async () => {
    const before = Date.now();
    const { email, userId, result } = await invite("inv");
    expect(result).toEqual({ ok: true, mailed: true });
    const row = await staffRow(userId);
    expect(row?.role).toBe("lector");
    expect(row?.display_name).toBe("Prueba inv");
    expect(Math.abs(Date.parse(row?.invited_at ?? "") - before)).toBeLessThan(10_000);
    expect(Date.parse(row?.mfa_setup_until ?? "") - Date.parse(row?.invited_at ?? "")).toBe(72 * 3600 * 1000);
    expect(ctx.mails).toHaveLength(1);
    expect(ctx.mails[0].to).toBe(email);
    expect(ctx.mails[0].subject).toBe(INVITE_SUBJECT);
    expect(lastLink().tipo).toBe("invite");
    expect(await audit(userId)).toEqual([{ action: "invite", actor_user_id: admin.userId }]);
  });

  it("refuses an email that already has a staff row or an account, without mail or audit", async () => {
    const { email, userId } = await invite("inv-dup");
    ctx.mails.length = 0;
    expect(await inviteMember(admin.client, { name: "Otra", email: email.toUpperCase(), role: "admin" })).toEqual({ ok: false, error: "exists" });
    expect(await inviteMember(admin.client, { name: "Otra", email: lector.email, role: "lector" })).toEqual({ ok: false, error: "exists" });
    // An Auth user with no staff row (unconfirmed, as an invite leaves it): refused, no row attached.
    const stranger = `inv-stranger.${run}@example.org`;
    const { data, error } = await db.auth.admin.generateLink({ type: "invite", email: stranger });
    if (error) throw error;
    userIds.push(data.user.id);
    expect(await inviteMember(admin.client, { name: "Extraña", email: stranger, role: "lector" })).toEqual({ ok: false, error: "exists" });
    expect(await staffRow(data.user.id)).toBeNull();
    expect(ctx.mails).toHaveLength(0);
    expect(await audit(userId)).toHaveLength(1);
  });

  it("refuses invalid input", async () => {
    expect(await inviteMember(admin.client, { name: "", email: `x.${run}@example.org`, role: "lector" })).toEqual({ ok: false, error: "invalid" });
    expect(await inviteMember(admin.client, { name: "X", email: "no-es-correo", role: "lector" })).toEqual({ ok: false, error: "invalid" });
    expect(
      await inviteMember(admin.client, { name: "X", email: `x.${run}@example.org`, role: "owner" as "admin" }),
    ).toEqual({ ok: false, error: "invalid" });
    expect(ctx.mails).toHaveLength(0);
  });

  it("a mail failure still creates the row and says so (mailed false)", async () => {
    ctx.failNextMail = true;
    const { userId, result } = await invite("inv-nomail");
    expect(result).toEqual({ ok: true, mailed: false });
    expect(await staffRow(userId)).not.toBeNull();
  });
});

describe("R35: an invite whose database step fails leaves no Auth user", SLOW, () => {
  async function authUserByEmail(email: string) {
    const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (error) throw error;
    return data.users.find((u) => u.email === email) ?? null;
  }

  it.each(["forbidden", "last_admin", "invalid"])("a refusal (%s): the user is removed and a second invite succeeds", async (code) => {
    const email = `r35-${code}.${run}@example.org`;
    const rpc = vi.spyOn(db, "rpc").mockResolvedValueOnce({ data: code, error: null } as never);
    try {
      expect(await inviteMember(admin.client, { name: "R35", email, role: "lector" })).toEqual({ ok: false, error: code });
    } finally {
      rpc.mockRestore();
    }
    expect(await authUserByEmail(email)).toBeNull();
    expect(ctx.mails).toHaveLength(0);
    const again = await inviteMember(admin.client, { name: "R35", email, role: "lector" });
    expect(again).toEqual({ ok: true, mailed: true });
    const user = await authUserByEmail(email);
    if (user) userIds.push(user.id);
    expect(user && (await staffRow(user.id))?.role).toBe("lector");
  });

  it("a database error: the user is removed", async () => {
    const email = `r35-error.${run}@example.org`;
    const rpc = vi.spyOn(db, "rpc").mockResolvedValueOnce({ data: null, error: { code: "XX000" } } as never);
    try {
      expect(await inviteMember(admin.client, { name: "R35", email, role: "lector" })).toEqual({ ok: false, error: "failed" });
    } finally {
      rpc.mockRestore();
    }
    expect(await authUserByEmail(email)).toBeNull();
  });

  it("a failed cleanup says an account may be left behind", async () => {
    const email = `r35-orphan.${run}@example.org`;
    const rpc = vi.spyOn(db, "rpc").mockResolvedValueOnce({ data: "forbidden", error: null } as never);
    const del = vi.spyOn(db.auth.admin, "deleteUser").mockResolvedValueOnce({ data: { user: null }, error: new Error("down") } as never);
    try {
      expect(await inviteMember(admin.client, { name: "R35", email, role: "lector" })).toEqual({ ok: false, error: "orphan" });
    } finally {
      rpc.mockRestore();
      del.mockRestore();
    }
    const left = await authUserByEmail(email);
    expect(left).not.toBeNull();
    if (left) userIds.push(left.id);
    expect(teamErrorMessage("orphan")).toContain("panel de Supabase");
  });

  it("never deletes a user this call did not create", async () => {
    const email = `r35-ajena.${run}@example.org`;
    const { data, error } = await db.auth.admin.generateLink({ type: "invite", email });
    if (error) throw error;
    userIds.push(data.user.id);
    await new Promise((r) => setTimeout(r, 2500));
    // As if the earlier user appeared after the lookup (a concurrent invite): the lookup misses it.
    const list = vi.spyOn(db.auth.admin, "listUsers").mockResolvedValueOnce({ data: { users: [], aud: "authenticated" }, error: null } as never);
    const rpc = vi.spyOn(db, "rpc").mockResolvedValueOnce({ data: "failed", error: null } as never);
    try {
      expect(await inviteMember(admin.client, { name: "R35", email, role: "lector" })).toEqual({ ok: false, error: "failed" });
    } finally {
      list.mockRestore();
      rpc.mockRestore();
    }
    expect((await db.auth.admin.getUserById(data.user.id)).data.user?.id).toBe(data.user.id);
  });
});

describe("resendInvite", SLOW, () => {
  it("sends a new link; the old token no longer verifies", async () => {
    const { userId } = await invite("reenvio");
    const old = lastLink();
    ctx.mails.length = 0;
    expect(await resendInvite(admin.client, userId)).toEqual({ ok: true, mailed: true });
    expect(ctx.mails).toHaveLength(1);
    expect(ctx.mails[0].subject).toBe(INVITE_SUBJECT);
    const fresh = lastLink();
    expect(fresh.t).not.toBe(old.t);
    expect((await newClient().auth.verifyOtp({ token_hash: old.t, type: old.tipo })).error).not.toBeNull();
    expect((await audit(userId)).map((a) => a.action)).toEqual(["invite", "resend"]);
  });

  it("R33: a resend after a cutoff gives a link that redeems", async () => {
    const { userId } = await invite("reenvio-corte");
    // A factor reset on the invited person sets sessions_valid_after.
    expect((await resetFactor(admin.client, userId)).ok).toBe(true);
    expect((await staffRow(userId))?.sessions_valid_after).not.toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(await resendInvite(admin.client, userId)).toEqual({ ok: true, mailed: true });
    const link = lastLink();
    ctx.current = newClient();
    const form = new FormData();
    form.set("t", link.t);
    form.set("tipo", link.tipo);
    expect(await act(() => redeemAccountLink({ error: null }, form))).toBe("redirect:/cuenta/contrasena");
  });

  it("is refused for a member who has set up their factor, and for an unknown id", async () => {
    expect(await resendInvite(admin.client, lector.userId)).toEqual({ ok: false, error: "invalid" });
    expect(await resendInvite(admin.client, randomUUID())).toEqual({ ok: false, error: "not_found" });
    expect(await resendInvite(admin.client, "no-es-uuid")).toEqual({ ok: false, error: "invalid" });
    expect(ctx.mails).toHaveLength(0);
  });
});

describe("resetFactor, removeMember, restoreMember", SLOW, () => {
  it("resetFactor: factors gone, cutoff set, notice mailed, the old aal2 session refused", async () => {
    const member = await staffSession(db, { label: "eq-reset", role: "lector", run });
    sessions.push(member);
    expect((await staffCaller(member.client))?.role).toBe("lector");
    ctx.current = admin.client;
    expect(await resetFactor(admin.client, member.userId)).toEqual({ ok: true, mailed: true, factorsRemoved: true });
    const { data: factors, error } = await db.auth.admin.mfa.listFactors({ userId: member.userId });
    if (error) throw error;
    expect(factors.factors).toHaveLength(0);
    const row = await staffRow(member.userId);
    expect(row?.sessions_valid_after).not.toBeNull();
    expect(Date.parse(row?.mfa_setup_until ?? "")).toBeGreaterThan(Date.now() + 71 * 3600 * 1000);
    expect(ctx.mails).toEqual([expect.objectContaining({ to: member.email, subject: NOTICE_SUBJECT })]);
    expect(await staffReply(member.client, "MDA-0001", "Nota", true)).toEqual(forbidden);
    expect((await member.client.rpc("is_staff")).data).toBe(false);
    expect((await audit(member.userId)).map((a) => a.action)).toEqual(["reset_factor"]);
  });

  it("removeMember: refused on the next call, row kept, old note keeps its author; restoreMember brings them back", async () => {
    const member = await staffSession(db, { label: "eq-quitar", role: "lector", run });
    sessions.push(member);
    const { data: ticket, error } = await db
      .from("tickets")
      .insert({
        source: "reclutamiento",
        sender_kind: "candidate",
        sender_ref: `EQ-${run}`,
        contact_name: "Persona Prueba",
        contact_email: `persona.${run}@example.org`,
        category: "otro",
        subject: `Asunto ${run}`,
        status: "waiting_on_staff",
      })
      .select("id, number")
      .single();
    if (error) throw error;
    const seeded = await Promise.all([
      db.from("messages").insert({ ticket_id: ticket.id, author: "requester", body: "Mensaje inicial" }),
      db.from("case_links").insert({ ticket_id: ticket.id, token_hash: hashToken(randomBytes(32).toString("base64url")) }),
    ]);
    for (const r of seeded) if (r.error) throw r.error;
    expect((await staffReply(member.client, ticket.number, "Nota del lector", true)).ok).toBe(true);

    expect(await removeMember(admin.client, member.userId)).toEqual({ ok: true });
    expect(await staffReply(member.client, ticket.number, "Otra nota", true)).toEqual(forbidden);
    const row = await staffRow(member.userId);
    expect(row?.removed_at).not.toBeNull();
    expect(row?.sessions_valid_after).toBe(row?.removed_at);
    const detail = await getTicket(admin.client, ticket.number);
    expect(detail?.messages.find((m) => m.body === "Nota del lector")?.author_name).toBe("Prueba eq-quitar");
    const removed = (await listTeam(admin.client))?.find((m) => m.userId === member.userId);
    expect(removed?.state).toBe("removed");

    expect(await restoreMember(admin.client, member.userId)).toEqual({ ok: true });
    expect((await staffRow(member.userId))?.removed_at).toBeNull();
    // The old session stays cut off; a fresh sign-in works again.
    expect((await member.client.rpc("is_staff")).data).toBe(false);
    const again = await signInAgain(member);
    expect((await again.rpc("is_staff")).data).toBe(true);
    expect((await audit(member.userId)).map((a) => a.action)).toEqual(["remove", "restore"]);
    await db.from("messages").delete().eq("ticket_id", ticket.id);
    await db.from("case_links").delete().eq("ticket_id", ticket.id);
    await db.from("tickets").delete().eq("id", ticket.id);
  });
});

describe("listTeam", SLOW, () => {
  it("lists name, email, role, factor, last sign-in and state", async () => {
    const { email, userId } = await invite("lista");
    const team = await listTeam(admin.client);
    const invited = team?.find((m) => m.userId === userId);
    expect(invited).toEqual({
      userId,
      name: "Prueba lista",
      email,
      role: "lector",
      state: "invited",
      hasFactor: false,
      lastSignInAt: null,
    });
    const active = team?.find((m) => m.userId === lector.userId);
    expect(active).toMatchObject({ email: lector.email, role: "lector", state: "active", hasFactor: true });
    expect(active?.lastSignInAt).not.toBeNull();
  });
});

describe("guards", SLOW, () => {
  it("an admin cannot remove or reset themselves", async () => {
    expect(await removeMember(admin.client, admin.userId)).toEqual({ ok: false, error: "self" });
    expect(await resetFactor(admin.client, admin.userId)).toEqual({ ok: false, error: "self" });
    expect(await resendInvite(admin.client, admin.userId)).toEqual({ ok: false, error: "self" });
    expect(await restoreMember(admin.client, admin.userId)).toEqual({ ok: false, error: "self" });
    expect((await staffRow(admin.userId))?.removed_at).toBeNull();
    expect(ctx.mails).toHaveLength(0);
  });

  it("two admins removing each other at once: the lock lets one succeed, the last admin stays", async () => {
    const a = await staffSession(db, { label: "eq-a", role: "admin", run });
    const b = await staffSession(db, { label: "eq-b", role: "admin", run });
    sessions.push(a, b);
    // Only a and b are active admins during this test; the others are restored after.
    const { data: others, error } = await db
      .from("staff")
      .update({ removed_at: new Date().toISOString() })
      .eq("role", "admin")
      .is("removed_at", null)
      .not("user_id", "in", `(${a.userId},${b.userId})`)
      .select("user_id");
    if (error) throw error;
    try {
      // Through the actions (sequentially: the test cookie store serves one request at a time).
      expect(await removeMember(a.client, b.userId)).toEqual({ ok: true });
      expect(await removeMember(b.client, a.userId)).toEqual(forbidden);
      expect((await db.rpc("staff_team_action", { p_actor: a.userId, p_target: b.userId, p_action: "restore" })).data).toBe("ok");
      // Direct parallel calls of the database function (the sessions above are cut off now): the row lock serialises them.
      for (let i = 0; i < 5; i++) {
        const results = await Promise.all([
          db.rpc("staff_team_action", { p_actor: a.userId, p_target: b.userId, p_action: "remove" }),
          db.rpc("staff_team_action", { p_actor: b.userId, p_target: a.userId, p_action: "remove" }),
        ]);
        expect(results.map((r) => r.error)).toEqual([null, null]);
        expect(results.map((r) => r.data).sort()).toEqual(["last_admin", "ok"]);
        const winner = results[0].data === "ok" ? a : b;
        const loser = winner === a ? b : a;
        expect((await staffRow(winner.userId))?.removed_at).toBeNull();
        expect((await staffRow(loser.userId))?.removed_at).not.toBeNull();
        const back = await db.rpc("staff_team_action", { p_actor: winner.userId, p_target: loser.userId, p_action: "restore" });
        expect(back.data).toBe("ok");
      }
    } finally {
      const ids = (others ?? []).map((r) => r.user_id as string);
      if (ids.length > 0) await db.from("staff").update({ removed_at: null }).in("user_id", ids);
    }
  });
});

describe("as lector", SLOW, () => {
  it("every action is forbidden, listTeam gives nothing and the page redirects to /inbox", async () => {
    ctx.current = lector.client;
    const target = admin.userId;
    expect(await inviteMember(lector.client, { name: "X", email: `lx.${run}@example.org`, role: "lector" })).toEqual(forbidden);
    expect(await resendInvite(lector.client, target)).toEqual(forbidden);
    expect(await resetFactor(lector.client, target)).toEqual(forbidden);
    expect(await removeMember(lector.client, target)).toEqual(forbidden);
    expect(await restoreMember(lector.client, target)).toEqual(forbidden);
    expect(await listTeam(lector.client)).toBeNull();
    // The server actions themselves (public endpoints) check the request's session.
    expect(await teamActions.removeMember(target)).toEqual(forbidden);
    expect(await teamActions.inviteMember({ name: "X", email: `ly.${run}@example.org`, role: "admin" })).toEqual(forbidden);
    expect(await act(() => requireAdminSession())).toBe("redirect:/inbox");
    expect(ctx.mails).toHaveLength(0);
    expect((await staffRow(admin.userId))?.removed_at).toBeNull();
  });

  it("without a session: forbidden", async () => {
    const anon = newClient();
    ctx.current = anon;
    expect(await removeMember(anon, lector.userId)).toEqual(forbidden);
    expect(await listTeam(anon)).toBeNull();
  });
});

describe("R33: sendResetIfMember re-checks the target after generating the link", SLOW, () => {
  it("no mail when the member stops being a target between the two checks", async () => {
    const checks = [lector.email, null];
    await sendResetIfMember(lector.email, async () => checks.shift() ?? null);
    expect(ctx.mails).toHaveLength(0);
  });

  it("a mail when both checks pass", async () => {
    await sendResetIfMember(lector.email, async () => lector.email);
    expect(ctx.mails).toHaveLength(1);
    expect(lastLink().tipo).toBe("recovery");
  });
});
