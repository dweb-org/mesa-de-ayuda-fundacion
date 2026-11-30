// Viewing photo attachments against the local Supabase stack (addendum §5.3):
// the sender's case view and the staff action sign 60-second view URLs per
// request, only for ready images attached to a message of that ticket.
// Clean objects are written with the service role, as confirm would.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("next/headers", async () => {
  // staffCaller() reads the session-limit cookie (TASK-020); each staffSession() gets a valid one.
  const { staffSessionCookies } = await import("../helpers/staff-session");
  return { cookies: async () => staffSessionCookies() };
});

import * as attachmentStorage from "@/server/attachment-storage";
import { getCase } from "@/server/case-access";
import { attachmentUrls } from "@/server/staff";
import { getTicket } from "@/server/staff-queries";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hashToken } from "@/server/tokens";
import { staffSession } from "../helpers/staff-session";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const userIds: string[] = [];
const objects: string[] = [];

const webp = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 10, g: 90, b: 160 } } })
  .webp()
  .toBuffer();

function sessionClient(): SupabaseClient {
  return createClient(URL_, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function signedIn(label: string, staff: boolean): Promise<SupabaseClient> {
  if (staff) {
    // Staff sessions are at aal2 (TOTP verified), as is_staff() requires.
    const session = await staffSession(db, { label: `${label}.view`, role: "admin", run });
    userIds.push(session.userId);
    return session.client;
  }
  const email = `${label}.view.${run}@example.org`;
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
/** A ticket with one requester message, one staff message, one internal note and an active link. */
async function aTicket() {
  seq += 1;
  const { data: ticket, error } = await db
    .from("tickets")
    .insert({
      source: "voluntariado",
      sender_kind: "volunteer",
      sender_ref: `VOL-AV-${run}-${seq}`,
      contact_name: "Ana Prueba",
      contact_email: `ana.view.${run}@example.org`,
      category: "otro",
      subject: `Asunto ${run}`,
      status: "waiting_on_staff",
    })
    .select("id, number")
    .single();
  if (error) throw error;
  const messageIds: Record<"requester" | "staff" | "note", string> = { requester: "", staff: "", note: "" };
  for (const [key, row] of [
    ["requester", { author: "requester", body: "Mensaje inicial", internal: false }],
    ["staff", { author: "staff", body: "Respuesta", internal: false }],
    ["note", { author: "staff", body: "Nota", internal: true }],
  ] as const) {
    const { data, error: msgError } = await db
      .from("messages")
      .insert({ ticket_id: ticket.id, ...row })
      .select("id")
      .single();
    if (msgError) throw msgError;
    messageIds[key] = data.id as string;
  }
  const token = randomBytes(32).toString("base64url");
  const { data: link, error: linkError } = await db
    .from("case_links")
    .insert({ ticket_id: ticket.id, token_hash: hashToken(token) })
    .select("id")
    .single();
  if (linkError) throw linkError;
  return { id: ticket.id as string, number: ticket.number as string, token, linkId: link.id as string, messageIds };
}
type Ticket = Awaited<ReturnType<typeof aTicket>>;

/** An attachment row (and, for ready ones, its clean object), as confirm and the reply leave it. */
async function anAttachment(
  t: Ticket,
  options: { status?: "ready" | "pending" | "rejected"; messageId?: string | null } = {},
): Promise<string> {
  const status = options.status ?? "ready";
  const path = `${t.id}/${randomUUID()}.webp`;
  if (status === "ready") {
    const { error } = await db.storage.from("attachments").upload(path, webp, { contentType: "image/webp" });
    if (error) throw error;
    objects.push(path);
  }
  const { data, error } = await db
    .from("attachments")
    .insert({
      ticket_id: t.id,
      link_id: t.linkId,
      message_id: options.messageId === undefined ? t.messageIds.requester : options.messageId,
      storage_path: path,
      status,
      ...(status === "ready" ? { width: 40, height: 30, bytes: webp.length } : {}),
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

/** The JWT claims of a signed Storage URL's token. */
function tokenClaims(url: string): { exp: number; iat: number; url: string } {
  const token = new URL(url).searchParams.get("token") ?? "";
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}

let staffDb: SupabaseClient;
let otherDb: SupabaseClient;
const anonDb = sessionClient();

beforeAll(async () => {
  const { error } = await db.from("rate_limits").delete().like("key", "case:%");
  if (error) throw error;
  staffDb = await signedIn("staff", true);
  otherDb = await signedIn("otra", false);
});

beforeEach(() => {
  vi.stubEnv("ATTACHMENTS_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  // Leave the local stack as found: objects, then tickets (rows cascade), events and users.
  if (objects.length > 0) await db.storage.from("attachments").remove(objects);
  const { error } = await db.from("tickets").delete().like("sender_ref", `VOL-AV-${run}-%`);
  if (error) throw error;
  const { error: rlError } = await db.from("rate_limits").delete().like("key", "case:%");
  if (rlError) throw rlError;
  // staff.user_id is ON DELETE RESTRICT: staff rows go before their users.
  const { error: staffError } = await db.from("staff").delete().in("user_id", userIds);
  if (staffError) throw staffError;
  for (const id of userIds) {
    const { error: userError } = await db.auth.admin.deleteUser(id);
    if (userError) throw userError;
  }
});

describe("sender's case view", () => {
  it("case view lists the ticket's ready, attached images with 60-second signed URLs", async () => {
    const t = await aTicket();
    const first = await anAttachment(t);
    const second = await anAttachment(t);
    const view = await getCase(t.number, t.token);
    expect(view?.attachmentsEnabled).toBe(true);
    const requester = view!.messages.find((m) => m.author === "requester")!;
    expect(requester.attachments.map((a) => a.id).sort()).toEqual([first, second].sort());
    for (const a of requester.attachments) {
      expect(a).toMatchObject({ width: 40, height: 30 });
      expect(a.url).toContain("/object/sign/attachments/");
      expect(a.url.startsWith(URL_)).toBe(true);
      const claims = tokenClaims(a.url);
      expect(claims.exp - claims.iat).toBe(60);
    }
    // Only id, url, width and height reach the browser: no path, no status, no size.
    expect(Object.keys(requester.attachments[0]).sort()).toEqual(["height", "id", "url", "width"]);
    expect(view!.messages.find((m) => m.author === "staff")!.attachments).toEqual([]);
  });

  it("case view never lists another ticket's attachments, pending or unattached ones", async () => {
    const t = await aTicket();
    const other = await aTicket();
    const listed = await anAttachment(t);
    await anAttachment(t, { status: "pending", messageId: null });
    await anAttachment(t, { status: "rejected", messageId: null });
    await anAttachment(t, { messageId: null }); // ready, never attached
    await anAttachment(t, { messageId: t.messageIds.note }); // on an internal note (never shown to the sender)
    await anAttachment(other);
    const view = await getCase(t.number, t.token);
    expect(view!.messages.flatMap((m) => m.attachments.map((a) => a.id))).toEqual([listed]);
    expect(view!.messages).toHaveLength(2);
  });

  it("a Storage signing failure still returns the case: messages without images, a code-only log", async () => {
    const t = await aTicket();
    const id = await anAttachment(t);
    const sign = vi
      .spyOn(attachmentStorage, "signedViewUrls")
      .mockRejectedValueOnce(new Error("attachment storage failed: 503"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const view = await getCase(t.number, t.token);
      expect(sign).toHaveBeenCalledTimes(1);
      expect(view?.attachmentsEnabled).toBe(true);
      expect(view!.messages.map((m) => m.body)).toEqual(["Mensaje inicial", "Respuesta"]);
      for (const m of view!.messages) expect(m.attachments).toEqual([]);
      const lines = logged.mock.calls.map((c) => c.join(" "));
      expect(lines).toEqual(["case: attachment URLs not signed [attachment_storage:unknown]"]);
      for (const line of lines) {
        expect(line).not.toContain(t.token);
        expect(line).not.toContain(id);
        expect(line).not.toContain(t.id);
      }
    } finally {
      sign.mockRestore();
      logged.mockRestore();
    }
    // The next read signs again.
    expect((await getCase(t.number, t.token))!.messages[0].attachments.map((a) => a.id)).toEqual([id]);
  });

  it("the stored file is served as image/webp", async () => {
    const t = await aTicket();
    await anAttachment(t);
    const view = await getCase(t.number, t.token);
    const res = await fetch(view!.messages[0].attachments[0].url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(Buffer.from(await res.arrayBuffer()).equals(webp)).toBe(true);
  });
});

describe("staff", () => {
  it("getTicket lists each message's ready images (id, width, height) through RLS", async () => {
    const t = await aTicket();
    const id = await anAttachment(t);
    await anAttachment(t, { status: "pending", messageId: null });
    const ticket = await getTicket(staffDb, t.number);
    const requester = ticket!.messages.find((m) => m.id === t.messageIds.requester)!;
    expect(requester.attachments).toEqual([{ id, width: 40, height: 30 }]);
    expect(ticket!.messages.find((m) => m.id === t.messageIds.staff)!.attachments).toEqual([]);
    // Non-staff sessions see neither the ticket nor its images.
    expect(await getTicket(otherDb, t.number)).toBeNull();
  });

  it("attachmentUrls: staff get a URL per ready attachment; no session and non-staff get forbidden", async () => {
    const t = await aTicket();
    const a = await anAttachment(t);
    const b = await anAttachment(t, { messageId: t.messageIds.note });
    await anAttachment(t, { status: "pending", messageId: null });
    await anAttachment(t, { messageId: null });
    await anAttachment(await aTicket());
    const result = await attachmentUrls(staffDb, t.number);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.urls).sort()).toEqual([a, b].sort());
    for (const url of Object.values(result.urls)) {
      expect(url).toContain("/object/sign/attachments/");
      const claims = tokenClaims(url);
      expect(claims.exp - claims.iat).toBe(60);
    }
    expect(await attachmentUrls(otherDb, t.number)).toEqual({ ok: false, error: "forbidden" });
    expect(await attachmentUrls(anonDb, t.number)).toEqual({ ok: false, error: "forbidden" });
    expect(await attachmentUrls(staffDb, "SOP-999999")).toEqual({ ok: false, error: "not_found" });
    expect(await attachmentUrls(staffDb, "no es un número")).toEqual({ ok: false, error: "not_found" });
  });

  it("signed URLs are made per request: two calls give different tokens", async () => {
    const t = await aTicket();
    const id = await anAttachment(t);
    const one = await attachmentUrls(staffDb, t.number);
    // A JWT's iat has one-second resolution; wait into the next second.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const two = await attachmentUrls(staffDb, t.number);
    if (!one.ok || !two.ok) throw new Error("expected ok");
    expect(one.urls[id]).not.toBe(two.urls[id]);
    expect(tokenClaims(two.urls[id]).iat).toBeGreaterThan(tokenClaims(one.urls[id]).iat);
    // The sender's view signs its own URL on each read too (fresh iat, 60 s left).
    const before = Math.floor(Date.now() / 1000);
    const view = await getCase(t.number, t.token);
    const claims = tokenClaims(view!.messages[0].attachments[0].url);
    expect(claims.iat).toBeGreaterThanOrEqual(before);
    expect(claims.exp).toBe(claims.iat + 60);
    expect(view!.messages[0].attachments[0].url).not.toBe(one.urls[id]);
    // Note: Storage signs deterministically, so two requests in the same second
    // get the same token for the same object. Nothing is stored or reused.
  });
});

describe("ATTACHMENTS_ENABLED off", () => {
  it("flag off: no attachments in the case view or the staff action", async () => {
    const t = await aTicket();
    await anAttachment(t);
    vi.stubEnv("ATTACHMENTS_ENABLED", "false");
    const view = await getCase(t.number, t.token);
    expect(view?.attachmentsEnabled).toBe(false);
    for (const m of view!.messages) expect(m.attachments).toEqual([]);
    expect(await attachmentUrls(staffDb, t.number)).toEqual({ ok: false, error: "not_found" });
    const ticket = await getTicket(staffDb, t.number);
    for (const m of ticket!.messages) expect(m.attachments).toEqual([]);
    // Non-staff still get forbidden, flag or not.
    expect(await attachmentUrls(otherDb, t.number)).toEqual({ ok: false, error: "forbidden" });
  });
});
