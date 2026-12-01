// Staff roles against the local Supabase stack (npm run test:integration):
// what an admin and a lector may do (spec §5.2, APR-007), that membership and
// aal2 are both required, and the author names getTicket returns. Real Auth
// users; the core functions run with each user's own session. Mail is stubbed.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("next/headers", async () => {
  // staffCaller() reads the session-limit cookie (TASK-020); each staffSession() gets a valid one.
  const { staffSessionCookies } = await import("../helpers/staff-session");
  return { cookies: async () => staffSessionCookies() };
});

import { sendMail } from "@/server/mail";
import { attachmentUrls, deleteTicket, reissueLink, setStatus, staffCaller, staffReply } from "@/server/staff";
import { getTicket } from "@/server/staff-queries";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hashToken } from "@/server/tokens";
import { staffSession, type StaffSession } from "../helpers/staff-session";
import { totpCode } from "../helpers/totp";

const mail = vi.mocked(sendMail);
const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const EMAIL_SUFFIX = `.${run}@example.org`;
const forbidden = { ok: false, error: "forbidden" };

function sessionClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

let seq = 0;
async function aTicket() {
  seq += 1;
  const { data: ticket, error } = await db
    .from("tickets")
    .insert({
      source: "reclutamiento",
      sender_kind: "candidate",
      sender_ref: `ROL-${run}-${seq}`,
      contact_name: "Persona Prueba",
      contact_email: `persona${EMAIL_SUFFIX}`,
      category: "otro",
      subject: `Asunto ${run}`,
      status: "waiting_on_staff",
    })
    .select("id, number")
    .single();
  if (error) throw error;
  const results = await Promise.all([
    db.from("messages").insert({ ticket_id: ticket.id, author: "requester", body: "Mensaje inicial" }),
    db.from("case_links").insert({ ticket_id: ticket.id, token_hash: hashToken(randomBytes(32).toString("base64url")) }),
  ]);
  for (const r of results) if (r.error) throw r.error;
  return { id: ticket.id as string, number: ticket.number as string };
}

/** Status, message count and link revocation: what the refused actions must leave alone. */
async function snapshot(id: string) {
  const [{ data: t, error: tError }, { count: messages, error: mError }, { data: links, error: lError }] =
    await Promise.all([
      db.from("tickets").select("status").eq("id", id).maybeSingle(),
      db.from("messages").select("*", { count: "exact", head: true }).eq("ticket_id", id),
      db.from("case_links").select("revoked_at").eq("ticket_id", id),
    ]);
  if (tError ?? mError ?? lError) throw tError ?? mError ?? lError;
  return { status: t?.status, messages, links };
}

let admin: StaffSession;
let lector: StaffSession;
let staffAal1: SupabaseClient;
let removedAal2: SupabaseClient;
let removedUserId: string;
let noRowAal2: SupabaseClient;

/** A signed-in user with a verified TOTP factor (aal2) and no staff row. */
async function nonMemberAal2(label: string): Promise<SupabaseClient> {
  const email = `${label}${EMAIL_SUFFIX}`;
  const password = randomBytes(24).toString("base64url");
  const { error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const client = sessionClient();
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  const { data: factor, error: enrollError } = await client.auth.mfa.enroll({ factorType: "totp" });
  if (enrollError) throw enrollError;
  const verify = (at: number) =>
    client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: totpCode(factor.totp.secret, at) });
  const now = Date.now() / 1000;
  let { error: verifyError } = await verify(now);
  if (verifyError) ({ error: verifyError } = await verify(now + 30));
  if (verifyError) throw verifyError;
  const { data: aal } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel !== "aal2") throw new Error("nonMemberAal2: not at aal2");
  return client;
}

beforeAll(async () => {
  admin = await staffSession(db, { label: "rol-admin", role: "admin", run });
  lector = await staffSession(db, { label: "rol-lector", role: "lector", run });

  // A staff member signed in with the password only: aal1.
  const member = await staffSession(db, { label: "rol-aal1", role: "admin", run });
  staffAal1 = sessionClient();
  const { error: aal1Error } = await staffAal1.auth.signInWithPassword({ email: member.email, password: member.password });
  if (aal1Error) throw aal1Error;
  const { data: aal } = await staffAal1.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel !== "aal1") throw new Error("expected an aal1 session");

  // A removed member whose session is still at aal2.
  const removed = await staffSession(db, { label: "rol-removed", role: "admin", run });
  const { error: removeError } = await db
    .from("staff")
    .update({ removed_at: new Date().toISOString() })
    .eq("user_id", removed.userId);
  if (removeError) throw removeError;
  removedAal2 = removed.client;
  removedUserId = removed.userId;

  noRowAal2 = await nonMemberAal2("rol-norow");
}, 60_000);

afterAll(async () => {
  // Leave the local database as found (the pgTAP tests count rows). Users are
  // found by this run's email suffix, so one a failing helper created is
  // removed too.
  const { error } = await db.from("tickets").delete().like("sender_ref", `ROL-${run}-%`);
  if (error) throw error;
  const ids: string[] = [];
  for (let page = 1; ; page += 1) {
    const { data, error: listError } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (listError) throw listError;
    ids.push(...data.users.filter((u) => u.email?.endsWith(EMAIL_SUFFIX)).map((u) => u.id));
    if (data.users.length < 1000) break;
  }
  if (ids.length === 0) return;
  const { error: eventsError } = await db.from("ticket_events").delete().in("actor", ids.map((id) => `staff:${id}`));
  if (eventsError) throw eventsError;
  // staff.user_id is ON DELETE RESTRICT: staff rows go before their users.
  const { error: staffError } = await db.from("staff").delete().in("user_id", ids);
  if (staffError) throw staffError;
  for (const id of ids) {
    const { error: userError } = await db.auth.admin.deleteUser(id);
    if (userError) throw userError;
  }
});

beforeEach(() => {
  mail.mockReset();
  mail.mockResolvedValue(undefined);
});

describe("staffCaller", () => {
  it("returns the user id and role of an aal2 member", async () => {
    expect(await staffCaller(admin.client)).toEqual({ userId: admin.userId, role: "admin" });
    expect(await staffCaller(lector.client)).toEqual({ userId: lector.userId, role: "lector" });
  });

  it("is null at aal1, for a removed member, for a user without a staff row and without a session", async () => {
    expect(await staffCaller(staffAal1)).toBeNull();
    expect(await staffCaller(removedAal2)).toBeNull();
    expect(await staffCaller(noRowAal2)).toBeNull();
    expect(await staffCaller(sessionClient())).toBeNull();
  });
});

describe("lector", () => {
  it("may add an internal note without a status", async () => {
    const t = await aTicket();
    expect(await staffReply(lector.client, t.number, "x", true)).toEqual({ ok: true, mailed: false });
    expect((await snapshot(t.id)).messages).toBe(2);
    expect(mail).not.toHaveBeenCalled();
  });

  it("may not change the status with a note", async () => {
    const t = await aTicket();
    const before = await snapshot(t.id);
    expect(await staffReply(lector.client, t.number, "x", true, "resolved")).toEqual(forbidden);
    expect(await snapshot(t.id)).toEqual(before);
  });

  it("may not reply to the requester", async () => {
    const t = await aTicket();
    const before = await snapshot(t.id);
    expect(await staffReply(lector.client, t.number, "x", false)).toEqual(forbidden);
    expect(await snapshot(t.id)).toEqual(before);
    expect(mail).not.toHaveBeenCalled();
  });

  it("may not set the status, reissue the link or delete the ticket", async () => {
    const t = await aTicket();
    const before = await snapshot(t.id);
    expect(await setStatus(lector.client, t.number, "resolved")).toEqual(forbidden);
    expect(await reissueLink(lector.client, t.number)).toEqual(forbidden);
    expect(await deleteTicket(lector.client, t.number)).toEqual(forbidden);
    expect(await snapshot(t.id)).toEqual(before);
    expect(mail).not.toHaveBeenCalled();
  });

  it("may view the ticket's photos", async () => {
    const t = await aTicket();
    expect(await attachmentUrls(lector.client, t.number)).toEqual({ ok: true, urls: {} });
  });
});

describe("admin", () => {
  it("may do every action", async () => {
    const t = await aTicket();
    expect(await staffReply(admin.client, t.number, "Nota", true)).toEqual({ ok: true, mailed: false });
    expect(await staffReply(admin.client, t.number, "Nota", true, "waiting_on_requester")).toEqual({ ok: true, mailed: false });
    expect(await staffReply(admin.client, t.number, "Hola", false)).toEqual({ ok: true, mailed: true });
    expect(await setStatus(admin.client, t.number, "resolved")).toEqual({ ok: true });
    expect(await reissueLink(admin.client, t.number)).toEqual({ ok: true, mailed: true });
    expect(await attachmentUrls(admin.client, t.number)).toEqual({ ok: true, urls: {} });
    expect(await deleteTicket(admin.client, t.number)).toEqual({ ok: true });
    expect((await snapshot(t.id)).status).toBeUndefined();
  });
});

describe("refused callers", () => {
  for (const [label, client] of [
    ["a staff member at aal1", () => staffAal1],
    ["a removed member at aal2", () => removedAal2],
    ["a user at aal2 without a staff row", () => noRowAal2],
  ] as const) {
    it(`${label} gets forbidden from every action and changes nothing`, async () => {
      const t = await aTicket();
      const before = await snapshot(t.id);
      const as = client();
      expect(await staffReply(as, t.number, "x", true)).toEqual(forbidden);
      expect(await staffReply(as, t.number, "x", false)).toEqual(forbidden);
      expect(await setStatus(as, t.number, "resolved")).toEqual(forbidden);
      expect(await reissueLink(as, t.number)).toEqual(forbidden);
      expect(await deleteTicket(as, t.number)).toEqual(forbidden);
      expect(await attachmentUrls(as, t.number)).toEqual(forbidden);
      expect(await snapshot(t.id)).toEqual(before);
      expect(mail).not.toHaveBeenCalled();
    });
  }
});

describe("author names", () => {
  it("getTicket names the staff author through the caller's session, and none for the requester", async () => {
    const t = await aTicket();
    expect(await staffReply(admin.client, t.number, "Nota del admin", true)).toMatchObject({ ok: true });
    for (const reader of [admin.client, lector.client]) {
      const ticket = await getTicket(reader, t.number);
      const requester = ticket?.messages.find((m) => m.author === "requester");
      const note = ticket?.messages.find((m) => m.body === "Nota del admin");
      expect(requester?.author_name).toBeNull();
      expect(note?.author_name).toBe("Prueba rol-admin");
    }
  });

  it("keeps the name of a removed member", async () => {
    const t = await aTicket();
    const { error } = await db
      .from("messages")
      .insert({ ticket_id: t.id, author: "staff", staff_user_id: removedUserId, body: "Antigua", internal: true });
    if (error) throw error;
    const note = (await getTicket(lector.client, t.number))?.messages.find((m) => m.body === "Antigua");
    expect(note?.author_name).toBe("Prueba rol-removed");
  });

  it("is null for a staff message without an author", async () => {
    const t = await aTicket();
    const { error } = await db.from("messages").insert({ ticket_id: t.id, author: "staff", body: "Sin autor", internal: true });
    if (error) throw error;
    const note = (await getTicket(admin.client, t.number))?.messages.find((m) => m.body === "Sin autor");
    expect(note?.author_name).toBeNull();
  });
});

