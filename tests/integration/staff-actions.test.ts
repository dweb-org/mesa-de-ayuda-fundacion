// Staff actions against the local Supabase stack (npm run test:integration).
// Real Auth users sign in with a password; the core functions run with each
// user's own session, exactly as the server actions do. Mail is stubbed.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("next/headers", async () => {
  // staffCaller() reads the session-limit cookie (TASK-020); each staffSession() gets a valid one.
  const { staffSessionCookies } = await import("../helpers/staff-session");
  return { cookies: async () => staffSessionCookies() };
});

import { getCase } from "@/server/case-access";
import { sendMail } from "@/server/mail";
import { deleteTicket, reissueLink, setStatus, staffReply } from "@/server/staff";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hashToken } from "@/server/tokens";
import { staffSession } from "../helpers/staff-session";

const mail = vi.mocked(sendMail);
const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const CONTACT = `persona.${run}@example.org`;

const userIds: string[] = [];

function sessionClient(): SupabaseClient {
  return createClient(URL_, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function signedIn(label: string, staff: boolean): Promise<SupabaseClient> {
  if (staff) {
    // Staff sessions are at aal2 (TOTP verified), as is_staff() requires.
    const session = await staffSession(db, { label, role: "admin", run });
    userIds.push(session.userId);
    return session.client;
  }
  const email = `${label}.${run}@example.org`;
  const password = randomBytes(24).toString("base64url");
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  userIds.push(data.user.id);
  const client = sessionClient();
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  return client;
}

let seq = 0;
/** A ticket with one requester message and one active link; returns its number, id and token. */
async function aTicket(overrides: Record<string, unknown> = {}) {
  seq += 1;
  const { data: ticket, error } = await db
    .from("tickets")
    .insert({
      source: "reclutamiento",
      sender_kind: "candidate",
      sender_ref: `MDL-${run}-${seq}`,
      contact_name: "Persona Prueba",
      contact_email: CONTACT,
      category: "otro",
      subject: `Asunto ${run}`,
      status: "waiting_on_staff",
      ...overrides,
    })
    .select("id, number")
    .single();
  if (error) throw error;
  const token = randomBytes(32).toString("base64url");
  const results = await Promise.all([
    db.from("messages").insert({ ticket_id: ticket.id, author: "requester", body: "Mensaje inicial" }),
    db.from("case_links").insert({ ticket_id: ticket.id, token_hash: hashToken(token) }),
  ]);
  for (const r of results) if (r.error) throw r.error;
  return { id: ticket.id as string, number: ticket.number as string, token };
}

async function ticketRow(id: string) {
  const { data, error } = await db
    .from("tickets")
    .select("status, resolved_at, closed_at, last_activity_at, notify_failed_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function count(table: string, column: string, value: string): Promise<number> {
  const { count: n, error } = await db.from(table).select("*", { count: "exact", head: true }).eq(column, value);
  if (error) throw error;
  return n ?? 0;
}

let staffDb: SupabaseClient;
let otherDb: SupabaseClient;
const anonDb = sessionClient();

beforeAll(async () => {
  staffDb = await signedIn("staff", true);
  otherDb = await signedIn("otra", false);
});

afterAll(async () => {
  // Leave the local database as found (the pgTAP tests count rows).
  const { error } = await db.from("tickets").delete().like("sender_ref", `MDL-${run}-%`);
  if (error) throw error;
  const { error: eventsError } = await db.from("ticket_events").delete().in("actor", userIds.map((id) => `staff:${id}`));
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
  mail.mockReset();
  mail.mockResolvedValue(undefined);
});

describe("authorization", () => {
  for (const [label, client] of [
    ["a non-staff session", () => otherDb],
    ["no session", () => anonDb],
  ] as const) {
    it(`${label} gets an error from every action and changes nothing`, async () => {
      const t = await aTicket();
      const as = client();
      expect(await staffReply(as, t.number, "Hola", false)).toEqual({ ok: false, error: "forbidden" });
      expect(await staffReply(as, t.number, "Nota", true)).toEqual({ ok: false, error: "forbidden" });
      expect(await setStatus(as, t.number, "resolved")).toEqual({ ok: false, error: "forbidden" });
      expect(await reissueLink(as, t.number)).toEqual({ ok: false, error: "forbidden" });
      expect(await deleteTicket(as, t.number)).toEqual({ ok: false, error: "forbidden" });

      expect(mail).not.toHaveBeenCalled();
      expect((await ticketRow(t.id))?.status).toBe("waiting_on_staff");
      expect(await count("messages", "ticket_id", t.id)).toBe(1);
      const { data: link } = await db.from("case_links").select("revoked_at").eq("ticket_id", t.id).single();
      expect(link?.revoked_at).toBeNull();
    });
  }

  it("a non-staff session reads no tickets through RLS", async () => {
    await aTicket();
    const { data, error } = await otherDb.from("tickets").select("id");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("an aal2 session from before sessions_valid_after is refused at once (factor reset, removal)", async () => {
    const member = await staffSession(db, { label: "cortado", role: "admin", run });
    userIds.push(member.userId);
    const t = await aTicket();
    // Control: the same client works before the cutoff.
    expect(await setStatus(member.client, t.number, "resolved")).toEqual({ ok: true });

    const { error } = await db
      .from("staff")
      .update({ sessions_valid_after: new Date().toISOString() })
      .eq("user_id", member.userId);
    if (error) throw error;

    expect(await setStatus(member.client, t.number, "closed")).toEqual({ ok: false, error: "forbidden" });
    expect(await staffReply(member.client, t.number, "Nota", true)).toEqual({ ok: false, error: "forbidden" });
    const { data, error: readError } = await member.client.from("tickets").select("id");
    expect(readError).toBeNull();
    expect(data).toEqual([]);
    expect((await ticketRow(t.id))?.status).toBe("resolved");
  });
});

describe("staffReply", () => {
  it("an internal note sends no mail, changes nothing else and is stored as internal", async () => {
    const t = await aTicket({ notify_failed_at: new Date().toISOString() });
    const before = await ticketRow(t.id);
    const result = await staffReply(staffDb, t.number, "Nota solo para el equipo", true);
    expect(result).toEqual({ ok: true, mailed: false });
    expect(mail).not.toHaveBeenCalled();
    const after = await ticketRow(t.id);
    expect(after?.status).toBe("waiting_on_staff");
    expect(after?.last_activity_at).toBe(before?.last_activity_at);
    expect(after?.notify_failed_at).toBe(before?.notify_failed_at);
    const { data: links } = await db.from("case_links").select("token_hash, revoked_at").eq("ticket_id", t.id);
    expect(links).toEqual([{ token_hash: hashToken(t.token), revoked_at: null }]);
    const { data } = await db.from("messages").select("author, body, internal").eq("ticket_id", t.id).eq("author", "staff");
    expect(data).toEqual([{ author: "staff", body: "Nota solo para el equipo", internal: true }]);
  });

  it("a reply mails a new link without the answer text; the earlier link keeps working (owner decision)", async () => {
    const t = await aTicket({ notify_failed_at: new Date().toISOString() });
    const body = `Respuesta ${run} <b>con marcas</b>`;
    const result = await staffReply(staffDb, t.number, body, false);
    expect(result).toEqual({ ok: true, mailed: true });
    expect(mail).toHaveBeenCalledTimes(1);
    const [to, subject, text] = mail.mock.calls[0];
    expect(to).toBe(CONTACT);
    expect(subject).toBe(`Tienes una respuesta en tu caso ${t.number}`);
    expect(text).not.toContain(body);
    const token = text.match(/#k=([A-Za-z0-9_-]{43})/)?.[1] ?? "";
    expect(token).not.toBe(t.token);
    // Links stay valid: a reply issues a link for its email and revokes nothing.
    const { data: active } = await db
      .from("case_links")
      .select("token_hash")
      .eq("ticket_id", t.id)
      .is("revoked_at", null)
      .order("created_at");
    expect(active).toEqual([{ token_hash: hashToken(t.token) }, { token_hash: hashToken(token) }]);
    expect(await getCase(t.number, t.token)).not.toBeNull();
    expect(await getCase(t.number, token)).not.toBeNull();
    const row = await ticketRow(t.id);
    expect(row?.status).toBe("waiting_on_requester");
    // The email with the new link went out: the "correo no enviado" mark is cleared.
    expect(row?.notify_failed_at).toBeNull();
  });

  it("a whitespace-only reply or note is refused before writing; other text is stored verbatim", async () => {
    const t = await aTicket();
    for (const internal of [false, true]) {
      expect(await staffReply(staffDb, t.number, " \n\t ", internal)).toEqual({ ok: false, error: "invalid" });
    }
    expect(await count("messages", "ticket_id", t.id)).toBe(1);
    expect(await staffReply(staffDb, t.number, "  Hola  ", true)).toEqual({ ok: true, mailed: false });
    const { data } = await db.from("messages").select("body").eq("ticket_id", t.id).eq("author", "staff");
    expect(data).toEqual([{ body: "  Hola  " }]);
    expect(mail).not.toHaveBeenCalled();
  });

  it("a bad APP_URL after the reply is stored answers ok with mailed false, so the reply is not sent twice", async () => {
    const t = await aTicket();
    vi.stubEnv("APP_URL", "no es una URL");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await staffReply(staffDb, t.number, "Hola", false)).toEqual({ ok: true, mailed: false });
      expect(await reissueLink(staffDb, t.number)).toEqual({ ok: true, mailed: false });
    } finally {
      vi.unstubAllEnvs();
      log.mockRestore();
    }
    expect(mail).not.toHaveBeenCalled();
    expect(await count("messages", "ticket_id", t.id)).toBe(2);
    expect((await ticketRow(t.id))?.notify_failed_at).not.toBeNull();
  });

  it("a reply sets the status the owner chose", async () => {
    const t = await aTicket();
    expect(await staffReply(staffDb, t.number, "Listo", false, "resolved")).toEqual({ ok: true, mailed: true });
    const row = await ticketRow(t.id);
    expect(row?.status).toBe("resolved");
    expect(row?.resolved_at).not.toBeNull();
  });

  it("a reply whose mail fails is still saved and marks the ticket 'correo no enviado'", async () => {
    const t = await aTicket();
    mail.mockRejectedValue(new Error(`SMTP down for ${CONTACT}`));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await staffReply(staffDb, t.number, "Hola", false)).toEqual({ ok: true, mailed: false });
    expect(log).toHaveBeenCalledWith(`staff: reply mail not sent for ${t.number}`);
    for (const call of log.mock.calls) expect(String(call)).not.toContain(CONTACT);
    log.mockRestore();
    expect((await ticketRow(t.id))?.notify_failed_at).not.toBeNull();
    expect(await count("messages", "ticket_id", t.id)).toBe(2);
  });

  it("rejects an empty or over-long body before writing", async () => {
    const t = await aTicket();
    expect(await staffReply(staffDb, t.number, "", false)).toEqual({ ok: false, error: "invalid" });
    expect(await staffReply(staffDb, t.number, "x".repeat(5001), false)).toEqual({ ok: false, error: "invalid" });
    expect(await count("messages", "ticket_id", t.id)).toBe(1);
    expect(mail).not.toHaveBeenCalled();
  });

  it("accepts a body of exactly 5000 characters", async () => {
    const t = await aTicket();
    expect(await staffReply(staffDb, t.number, "x".repeat(5000), true)).toEqual({ ok: true, mailed: false });
  });

  it("reports an unknown or malformed number as not found / invalid", async () => {
    expect(await staffReply(staffDb, "SOP-999999", "Hola", false)).toEqual({ ok: false, error: "not_found" });
    expect(await staffReply(staffDb, "../etc", "Hola", false)).toEqual({ ok: false, error: "invalid" });
  });
});

describe("setStatus", () => {
  it("resolves and closes with timestamps, and rejects an unknown status", async () => {
    const t = await aTicket();
    expect(await setStatus(staffDb, t.number, "resolved")).toEqual({ ok: true });
    expect((await ticketRow(t.id))?.resolved_at).not.toBeNull();
    expect(await setStatus(staffDb, t.number, "closed")).toEqual({ ok: true });
    expect((await ticketRow(t.id))?.closed_at).not.toBeNull();
    expect(await setStatus(staffDb, t.number, "waiting_on_staff")).toEqual({ ok: true });
    const reopened = await ticketRow(t.id);
    expect(reopened?.closed_at).toBeNull();
    expect(reopened?.resolved_at).toBeNull();
    expect(await setStatus(staffDb, t.number, "borrado" as never)).toEqual({ ok: false, error: "invalid" });
    expect(mail).not.toHaveBeenCalled();
  });
});

describe("reissueLink", () => {
  it("revokes every earlier link, mails a new working link and clears notify_failed_at", async () => {
    const t = await aTicket({ notify_failed_at: new Date().toISOString() });
    // A reply first, so the ticket holds two working links before the reissue.
    expect(await staffReply(staffDb, t.number, "Hola", false)).toEqual({ ok: true, mailed: true });
    const replyToken = mail.mock.calls[0][2].match(/#k=([A-Za-z0-9_-]{43})/)?.[1] ?? "";
    expect(await getCase(t.number, replyToken)).not.toBeNull();
    mail.mockClear();

    expect(await reissueLink(staffDb, t.number)).toEqual({ ok: true, mailed: true });

    expect(mail).toHaveBeenCalledTimes(1);
    const [to, subject, text] = mail.mock.calls[0];
    expect(to).toBe(CONTACT);
    expect(subject).toBe(`Recibimos tu caso ${t.number}`);
    const token = text.match(new RegExp(`/c/${t.number}#k=([A-Za-z0-9_-]{43})`))?.[1] ?? "";
    const { data: active } = await db.from("case_links").select("token_hash").eq("ticket_id", t.id).is("revoked_at", null);
    expect(active).toEqual([{ token_hash: hashToken(token) }]);
    // Only the newest link opens the case.
    expect(await getCase(t.number, t.token)).toBeNull();
    expect(await getCase(t.number, replyToken)).toBeNull();
    expect(await getCase(t.number, token)).not.toBeNull();
    expect((await ticketRow(t.id))?.notify_failed_at).toBeNull();
  });

  it("sets notify_failed_at when the new link's mail fails (starting unmarked)", async () => {
    const t = await aTicket();
    mail.mockRejectedValue(new Error("SMTP down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await reissueLink(staffDb, t.number)).toEqual({ ok: true, mailed: false });
    expect(log).toHaveBeenCalledWith(`staff: reissued link mail not sent for ${t.number}`);
    log.mockRestore();
    expect((await ticketRow(t.id))?.notify_failed_at).not.toBeNull();
    const { data: old } = await db.from("case_links").select("revoked_at").eq("token_hash", hashToken(t.token)).single();
    expect(old?.revoked_at).not.toBeNull();
  });
});

/** A mail stub that never settles, and a short send budget, for one test. */
function hangingMail() {
  vi.stubEnv("MAIL_SEND_BUDGET_MS", "200");
  mail.mockImplementation(() => new Promise<void>(() => {}));
  return vi.spyOn(console, "error").mockImplementation(() => {});
}

/** A mail stub that waits until released, so the test can look at the row mid-send. */
function heldMail() {
  let release: () => void = () => {};
  let started: () => void = () => {};
  const sending = new Promise<void>((resolve) => (started = resolve));
  mail.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
        started();
      }),
  );
  return { sending, release: () => release() };
}

describe("'correo no enviado' is set with the new link, before any email is tried", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  for (const [label, act] of [
    ["a reply", (n: string) => staffReply(staffDb, n, "Hola", false)],
    ["a reissue", (n: string) => reissueLink(staffDb, n)],
  ] as const) {
    it(`${label}: the mark is already set while the email is being sent, and cleared once it is sent`, async () => {
      const t = await aTicket();
      const held = heldMail();
      const done = act(t.number);
      await held.sending;
      // Had the function died here, the mark would say the new link was never mailed.
      expect((await ticketRow(t.id))?.notify_failed_at).not.toBeNull();
      held.release();
      expect(await done).toEqual({ ok: true, mailed: true });
      expect((await ticketRow(t.id))?.notify_failed_at).toBeNull();
    });

    it(`${label}: an email that never answers within the budget leaves the mark set (starting unmarked)`, async () => {
      const t = await aTicket();
      const log = hangingMail();
      expect(await act(t.number)).toEqual({ ok: true, mailed: false });
      log.mockRestore();
      expect((await ticketRow(t.id))?.notify_failed_at).not.toBeNull();
    });
  }
});

describe("'correo no enviado' and concurrent emails", () => {
  it("an earlier email sent after a newer link was issued does not clear the mark the newer one set", async () => {
    const t = await aTicket();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Reply A's email waits until released; reply B's email fails.
    let releaseA: () => void = () => {};
    let startedA: () => void = () => {};
    const sendingA = new Promise<void>((resolve) => (startedA = resolve));
    mail
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            releaseA = resolve;
            startedA();
          }),
      )
      .mockImplementationOnce(() => Promise.reject(new Error("SMTP down")));

    const a = staffReply(staffDb, t.number, "Primera", false);
    await sendingA;
    expect(await staffReply(staffDb, t.number, "Segunda", false)).toEqual({ ok: true, mailed: false });
    releaseA();
    expect(await a).toEqual({ ok: true, mailed: true });
    log.mockRestore();
    // B's link was never mailed, so the mark B set stays.
    expect((await ticketRow(t.id))?.notify_failed_at).not.toBeNull();
  });
});

describe("deleteTicket", () => {
  it("leaves no rows for that ticket", async () => {
    const t = await aTicket();
    await staffReply(staffDb, t.number, "Nota", true);
    expect(await deleteTicket(staffDb, t.number)).toEqual({ ok: true });
    expect(await count("tickets", "id", t.id)).toBe(0);
    expect(await count("messages", "ticket_id", t.id)).toBe(0);
    expect(await count("case_links", "ticket_id", t.id)).toBe(0);
    expect(await count("ticket_events", "ticket_id", t.id)).toBe(0);
    expect(await deleteTicket(staffDb, t.number)).toEqual({ ok: false, error: "not_found" });
  });
});
