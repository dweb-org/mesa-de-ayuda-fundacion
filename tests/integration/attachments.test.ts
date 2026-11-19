// Photo attachments against the local Supabase stack (npm run test:integration):
// slot request, a real PUT to the signed upload URL, confirm (check and
// re-encode), and the reply that links ready images. Mail is stubbed; the
// Turnstile siteverify call is answered by a fetch stub, never the network.
// Every other fetch (Supabase, Storage) passes through. Uploads are sent
// without an apikey header (Verified facts #2).
import { randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));

import { POST as postConfirmRoute } from "@/app/api/case/attachments/confirm/route";
import { POST as postSlotsRoute } from "@/app/api/case/attachments/route";
import { POST as postReplyRoute } from "@/app/api/case/reply/route";
import { drainStorageDeletions } from "@/server/attachment-cleanup";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hashToken } from "@/server/tokens";
import { SITEVERIFY_URL } from "@/server/turnstile";
import { heicGps, jpegBytes, jpegWithGps } from "../fixtures/images";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const TURNSTILE_SECRET = "test-turnstile-secret";
const GOOD_CAPTCHA = "captcha-ok";
const UUID_PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;

const realFetch = globalThis.fetch;
const siteverifyCalls: URLSearchParams[] = [];
// Storage failure: the next `failCleanDeletes` DELETEs of the clean bucket answer 503.
let failCleanDeletes = 0;
const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (failCleanDeletes > 0 && method === "DELETE" && url.endsWith("/storage/v1/object/attachments")) {
    failCleanDeletes -= 1;
    return new Response(JSON.stringify({ statusCode: "503", error: "Service Unavailable", message: "down" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!url.startsWith("https://challenges.cloudflare.com/")) return realFetch(input, init);
  expect(url).toBe(SITEVERIFY_URL);
  const params = new URLSearchParams(init?.body as URLSearchParams | string);
  siteverifyCalls.push(params);
  const success = params.get("secret") === TURNSTILE_SECRET && params.get("response") === GOOD_CAPTCHA;
  return Response.json({ success });
});

let seq = 0;
/** A ticket with one requester message and one active link. */
async function aTicket(overrides: Record<string, unknown> = {}) {
  seq += 1;
  const { data: ticket, error } = await db
    .from("tickets")
    .insert({
      source: "voluntariado",
      sender_kind: "volunteer",
      sender_ref: `VOL-AT-${run}-${seq}`,
      contact_name: "Ana Prueba",
      contact_email: `ana.${run}@example.org`,
      category: "otro",
      subject: `Asunto ${run}`,
      status: "waiting_on_requester",
      ...overrides,
    })
    .select("id, number")
    .single();
  if (error) throw error;
  const { error: msgError } = await db
    .from("messages")
    .insert({ ticket_id: ticket.id, author: "requester", body: "Mensaje inicial", internal: false });
  if (msgError) throw msgError;
  const token = randomBytes(32).toString("base64url");
  const { data: link, error: linkError } = await db
    .from("case_links")
    .insert({ ticket_id: ticket.id, token_hash: hashToken(token) })
    .select("id")
    .single();
  if (linkError) throw linkError;
  return { id: ticket.id as string, number: ticket.number as string, token, linkId: link.id as string };
}
type Ticket = Awaited<ReturnType<typeof aTicket>>;

/** A ready, unattached row on this ticket and link, inserted directly. */
async function readyRow(t: { id: string; linkId: string }): Promise<string> {
  const { data, error } = await db
    .from("attachments")
    .insert({
      ticket_id: t.id,
      link_id: t.linkId,
      storage_path: `${t.id}/${randomUUID()}.webp`,
      status: "ready",
      width: 1,
      height: 1,
      bytes: 1,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function objectExists(bucket: string, path: string): Promise<boolean> {
  const { data, error } = await db.storage.from(bucket).download(path);
  return !error && data !== null;
}

async function rowsFor(ticketId: string) {
  const { data, error } = await db
    .from("attachments")
    .select("id, link_id, message_id, storage_path, status, width, height, bytes, created_at")
    .eq("ticket_id", ticketId)
    .order("created_at");
  if (error) throw error;
  return data;
}

async function row(id: string) {
  const { data, error } = await db.from("attachments").select("*").eq("id", id).single();
  if (error) throw error;
  return data;
}

async function eventsFor(ticketId: string) {
  const { data, error } = await db.from("ticket_events").select("kind, actor, detail").eq("ticket_id", ticketId);
  if (error) throw error;
  return data;
}

async function requesterMessages(ticketId: string) {
  const { data, error } = await db
    .from("messages")
    .select("id, body")
    .eq("ticket_id", ticketId)
    .eq("author", "requester")
    .order("created_at");
  if (error) throw error;
  return data;
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const postSlots = (body: Record<string, unknown>, headers?: Record<string, string>) =>
  postSlotsRoute(post("/api/case/attachments", body, headers));
const postConfirm = (body: Record<string, unknown>) => postConfirmRoute(post("/api/case/attachments/confirm", body));
const postReply = (body: Record<string, unknown>) => postReplyRoute(post("/api/case/reply", body));

const slotsFor = (t: Ticket, count: number) =>
  postSlots({ number: t.number, token: t.token, count, turnstileToken: GOOD_CAPTCHA });
const confirmFor = async (t: Ticket, ids: string[]) => {
  const res = await postConfirm({ number: t.number, token: t.token, ids });
  expect(res.status).toBe(200);
  return (await res.json()) as { ready: string[]; rejected: string[] };
};
const replyFor = (t: Ticket, body: string, attachmentIds?: unknown) =>
  postReply({ number: t.number, token: t.token, body, turnstileToken: GOOD_CAPTCHA, attachmentIds });

/** One slot, as the case page would ask for it. */
async function oneSlot(t: Ticket): Promise<{ id: string; uploadUrl: string }> {
  const res = await slotsFor(t, 1);
  expect(res.status).toBe(200);
  const { slots } = (await res.json()) as { slots: { id: string; uploadUrl: string }[] };
  expect(slots).toHaveLength(1);
  return slots[0];
}

/** The browser's PUT: the file and its declared type, no apikey, no Supabase client. */
const put = (uploadUrl: string, body: Uint8Array, contentType: string) =>
  fetch(uploadUrl, { method: "PUT", body: body as Uint8Array<ArrayBuffer>, headers: { "content-type": contentType, "x-upsert": "false" } });

/** Slot, upload and confirm in one go; returns the id and the confirm answer. */
async function uploadAndConfirm(t: Ticket, bytes: Uint8Array, contentType: string) {
  const slot = await oneSlot(t);
  const res = await put(slot.uploadUrl, bytes, contentType);
  expect(res.ok).toBe(true);
  return { id: slot.id, result: await confirmFor(t, [slot.id]) };
}

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchStub);
  const { error } = await db.from("rate_limits").delete().like("key", "case:%");
  if (error) throw error;
});

beforeEach(() => {
  vi.stubEnv("TURNSTILE_SECRET", TURNSTILE_SECRET);
  vi.stubEnv("ATTACHMENTS_ENABLED", "true");
  vi.stubEnv("HEIC_ENABLED", "false");
  siteverifyCalls.length = 0;
  failCleanDeletes = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  // Leave the local stack as found: objects first (a ticket's rows cascade), then rows.
  const { data: tickets } = await db.from("tickets").select("id").like("sender_ref", `VOL-AT-${run}-%`);
  for (const { id } of tickets ?? []) {
    const rows = await rowsFor(id);
    await db.storage.from("attachments").remove(rows.map((r) => r.storage_path as string));
    await db.storage.from("attachments-incoming").remove(rows.map((r) => `${id}/${r.id}`));
  }
  const { error } = await db.from("tickets").delete().like("sender_ref", `VOL-AT-${run}-%`);
  if (error) throw error;
  const { error: rlError } = await db.from("rate_limits").delete().like("key", "case:%");
  if (rlError) throw rlError;
  vi.unstubAllGlobals();
});

describe("upload, check and confirm", () => {
  it("slot, upload, confirm: a JPEG ends ready as WebP in attachments, quarantine emptied", async () => {
    const t = await aTicket();
    const { id, result } = await uploadAndConfirm(t, jpegBytes, "image/jpeg");
    expect(result).toEqual({ ready: [id], rejected: [] });
    const r = await row(id);
    expect(r.status).toBe("ready");
    expect(r.link_id).toBe(t.linkId);
    expect(r.storage_path).toMatch(UUID_PATH);
    expect(r.storage_path.startsWith(`${t.id}/`)).toBe(true);
    expect(r).toMatchObject({ width: 40, height: 30 });
    expect(await objectExists("attachments", r.storage_path)).toBe(true);
    expect(await objectExists("attachments-incoming", `${t.id}/${id}`)).toBe(false);
  });

  it("disguised file is rejected and leaves no object", async () => {
    const t = await aTicket();
    const slot = await oneSlot(t);
    const res = await put(slot.uploadUrl, Buffer.from("<html><script>alert(1)</script></html>"), "image/png");
    expect(res.ok).toBe(true); // the bucket checks the declared type only
    expect(await objectExists("attachments-incoming", `${t.id}/${slot.id}`)).toBe(true);
    expect(await confirmFor(t, [slot.id])).toEqual({ ready: [], rejected: [slot.id] });
    const r = await row(slot.id);
    expect(r.status).toBe("rejected");
    expect(await objectExists("attachments", r.storage_path)).toBe(false);
    expect(await objectExists("attachments-incoming", `${t.id}/${slot.id}`)).toBe(false);
    expect(await eventsFor(t.id)).toContainEqual(
      expect.objectContaining({ kind: "attachment_rejected", detail: { id: slot.id, reason: "type" } }),
    );
  });

  it("the bucket refuses text/html and image/svg+xml content types and 8388609 bytes", async () => {
    const t = await aTicket();
    const res = await slotsFor(t, 3);
    expect(res.status).toBe(200);
    const { slots } = (await res.json()) as { slots: { id: string; uploadUrl: string }[] };
    const html = await put(slots[0].uploadUrl, Buffer.from("<html></html>"), "text/html");
    const svg = await put(slots[1].uploadUrl, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml");
    const big = await put(slots[2].uploadUrl, new Uint8Array(8_388_609), "image/jpeg");
    for (const r of [html, svg, big]) expect(r.ok).toBe(false);
    for (const s of slots) expect(await objectExists("attachments-incoming", `${t.id}/${s.id}`)).toBe(false);
    // confirm then finds no object: rejected as missing
    expect(await confirmFor(t, [slots[0].id])).toEqual({ ready: [], rejected: [slots[0].id] });
    expect(await eventsFor(t.id)).toContainEqual(
      expect.objectContaining({ kind: "attachment_rejected", detail: { id: slots[0].id, reason: "missing" } }),
    );
  });

  it("a signed upload URL cannot overwrite the uploaded object", async () => {
    const t = await aTicket();
    const slot = await oneSlot(t);
    expect((await put(slot.uploadUrl, jpegBytes, "image/jpeg")).ok).toBe(true);
    expect((await put(slot.uploadUrl, jpegBytes, "image/jpeg")).ok).toBe(false);
  });

  it("GPS EXIF is gone after re-encoding (stored object)", async () => {
    const t = await aTicket();
    const gps = await jpegWithGps();
    expect((await sharp(gps).metadata()).exif).toBeDefined();
    const { id, result } = await uploadAndConfirm(t, gps, "image/jpeg");
    expect(result.ready).toEqual([id]);
    const { data, error } = await db.storage.from("attachments").download((await row(id)).storage_path);
    if (error) throw error;
    const m = await sharp(Buffer.from(await data.arrayBuffer())).metadata();
    expect(m.format).toBe("webp");
    expect(m.exif).toBeUndefined();
    expect(m.icc).toBeUndefined();
    expect(m.xmp).toBeUndefined();
    expect(data.type).toBe("image/webp");
  });

  it("an iPhone-style HEIC with GPS ends ready as clean WebP (HEIC_ENABLED on)", async () => {
    vi.stubEnv("HEIC_ENABLED", "true");
    const t = await aTicket();
    const { id, result } = await uploadAndConfirm(t, heicGps, "image/heic");
    expect(result).toEqual({ ready: [id], rejected: [] });
    const r = await row(id);
    expect(r).toMatchObject({ status: "ready", width: 64, height: 48 });
    const { data, error } = await db.storage.from("attachments").download(r.storage_path);
    if (error) throw error;
    expect(data.type).toBe("image/webp");
    const m = await sharp(Buffer.from(await data.arrayBuffer())).metadata();
    expect(m).toMatchObject({ format: "webp", width: 64, height: 48 });
    expect(m.exif).toBeUndefined();
    expect(m.icc).toBeUndefined();
    expect(m.xmp).toBeUndefined();
  });

  it("with HEIC_ENABLED off, a HEIC is rejected as type and leaves no object", async () => {
    const t = await aTicket();
    const { id, result } = await uploadAndConfirm(t, heicGps, "image/heic");
    expect(result).toEqual({ ready: [], rejected: [id] });
    expect(await objectExists("attachments-incoming", `${t.id}/${id}`)).toBe(false);
    expect(await eventsFor(t.id)).toContainEqual(
      expect.objectContaining({ kind: "attachment_rejected", detail: { id, reason: "type" } }),
    );
  });

  it("a malformed HEIC is rejected, leaves no object, and the next confirm still works", async () => {
    vi.stubEnv("HEIC_ENABLED", "true");
    const t = await aTicket();
    const bad = await uploadAndConfirm(t, heicGps.subarray(0, 400), "image/heic");
    expect(bad.result).toEqual({ ready: [], rejected: [bad.id] });
    expect(await eventsFor(t.id)).toContainEqual(
      expect.objectContaining({ kind: "attachment_rejected", detail: { id: bad.id, reason: "decode" } }),
    );
    expect(await objectExists("attachments-incoming", `${t.id}/${bad.id}`)).toBe(false);
    expect(await objectExists("attachments", (await row(bad.id)).storage_path)).toBe(false);
    const good = await uploadAndConfirm(t, jpegBytes, "image/jpeg");
    expect(good.result).toEqual({ ready: [good.id], rejected: [] });
  });

  it("a failed attachment_set_result after the clean write leaves no clean object", async () => {
    const t = await aTicket();
    const slot = await oneSlot(t);
    expect((await put(slot.uploadUrl, jpegBytes, "image/jpeg")).ok).toBe(true);
    const realRpc = db.rpc.bind(db);
    const spy = vi.spyOn(db, "rpc").mockImplementation(((fn: string, args?: Record<string, unknown>) =>
      fn === "attachment_set_result" && args?.p_ready === true
        ? Promise.resolve({ data: null, error: { code: "40001", message: "forced" } })
        : realRpc(fn, args)) as typeof db.rpc);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await postConfirm({ number: t.number, token: t.token, ids: [slot.id] });
      expect(res.status).toBe(500);
      expect(logged.mock.calls.map(String).join(" ")).toContain("attachment_set_result:40001");
    } finally {
      spy.mockRestore();
      logged.mockRestore();
    }
    const r = await row(slot.id);
    expect(r.status).toBe("pending");
    expect(await objectExists("attachments", r.storage_path)).toBe(false);
  });

  it("a ticket deleted during confirm, plus a failed removal of the clean object, leaves the clean path queued", async () => {
    const t = await aTicket();
    const slot = await oneSlot(t);
    expect((await put(slot.uploadUrl, jpegBytes, "image/jpeg")).ok).toBe(true);
    const cleanPath = (await row(slot.id)).storage_path as string;
    const realRpc = db.rpc.bind(db);
    const spy = vi.spyOn(db, "rpc").mockImplementation(((fn: string, args?: Record<string, unknown>) => {
      if (fn !== "attachment_set_result" || args?.p_ready !== true) return realRpc(fn, args);
      return (async () => {
        // Meanwhile the ticket is deleted and its queued paths drained (the
        // clean object did not exist yet), and the next clean removal fails.
        const { error } = await db.from("tickets").delete().eq("id", t.id);
        if (error) throw error;
        const { error: qError } = await db.from("storage_deletions").delete().like("storage_path", `${t.id}/%`);
        if (qError) throw qError;
        failCleanDeletes = 1;
        return realRpc(fn, args);
      })();
    }) as typeof db.rpc);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await confirmFor(t, [slot.id])).toEqual({ ready: [], rejected: [slot.id] });
      expect(logged.mock.calls.map(String)).toEqual(["attachments: object not removed [attachment_storage:unknown]"]);
    } finally {
      spy.mockRestore();
      logged.mockRestore();
    }
    // The clean object outlived its row, but the drain will find it.
    expect(await objectExists("attachments", cleanPath)).toBe(true);
    const { data: queuedRows, error } = await db
      .from("storage_deletions")
      .select("bucket, storage_path")
      .eq("storage_path", cleanPath);
    if (error) throw error;
    expect(queuedRows).toEqual([{ bucket: "attachments", storage_path: cleanPath }]);

    await drainStorageDeletions();
    expect(await objectExists("attachments", cleanPath)).toBe(false);
    // The quarantine leftover is the object sweep's (by created_at); remove it here.
    await db.storage.from("attachments-incoming").remove([`${t.id}/${slot.id}`]);
  });

  it("confirm ignores another ticket's id and leaves it untouched", async () => {
    const a = await aTicket();
    const b = await aTicket();
    const bSlot = await oneSlot(b);
    expect((await put(bSlot.uploadUrl, jpegBytes, "image/jpeg")).ok).toBe(true);
    expect(await confirmFor(a, [bSlot.id])).toEqual({ ready: [], rejected: [bSlot.id] });
    expect((await row(bSlot.id)).status).toBe("pending");
    expect(await objectExists("attachments-incoming", `${b.id}/${bSlot.id}`)).toBe(true);
    expect(await eventsFor(b.id)).not.toContainEqual(expect.objectContaining({ kind: "attachment_rejected" }));
  });

  it("a repeated confirm reports an image that is already ready as ready, not rejected", async () => {
    const t = await aTicket();
    const { id, result } = await uploadAndConfirm(t, jpegBytes, "image/jpeg");
    expect(result).toEqual({ ready: [id], rejected: [] });
    const path = (await row(id)).storage_path as string;
    expect(await confirmFor(t, [id])).toEqual({ ready: [id], rejected: [] });
    expect((await row(id)).status).toBe("ready");
    expect(await objectExists("attachments", path)).toBe(true);
    expect(await eventsFor(t.id)).not.toContainEqual(expect.objectContaining({ kind: "attachment_rejected" }));
  });

  it("two concurrent confirms of the same upload both report it ready and keep its clean object", async () => {
    const t = await aTicket();
    const slot = await oneSlot(t);
    expect((await put(slot.uploadUrl, jpegBytes, "image/jpeg")).ok).toBe(true);
    const results = await Promise.all([confirmFor(t, [slot.id]), confirmFor(t, [slot.id])]);
    expect(results).toEqual([
      { ready: [slot.id], rejected: [] },
      { ready: [slot.id], rejected: [] },
    ]);
    const r = await row(slot.id);
    expect(r.status).toBe("ready");
    expect(await objectExists("attachments", r.storage_path)).toBe(true);
    expect(await objectExists("attachments-incoming", `${t.id}/${slot.id}`)).toBe(false);
  });

  it("an image already attached to a message is not reported ready again", async () => {
    const t = await aTicket();
    const id = await readyRow(t);
    expect((await replyFor(t, "con imagen", [id])).status).toBe(200);
    expect(await confirmFor(t, [id])).toEqual({ ready: [], rejected: [id] });
  });

  it("a pending row older than 1 hour is rejected as expired at confirm", async () => {
    const t = await aTicket();
    const slot = await oneSlot(t);
    expect((await put(slot.uploadUrl, jpegBytes, "image/jpeg")).ok).toBe(true);
    const { error } = await db
      .from("attachments")
      .update({ created_at: new Date(Date.now() - 3_601_000).toISOString() })
      .eq("id", slot.id);
    if (error) throw error;
    expect(await confirmFor(t, [slot.id])).toEqual({ ready: [], rejected: [slot.id] });
    expect((await row(slot.id)).status).toBe("rejected");
    expect(await objectExists("attachments-incoming", `${t.id}/${slot.id}`)).toBe(false);
    expect(await eventsFor(t.id)).toContainEqual(
      expect.objectContaining({ kind: "attachment_rejected", detail: { id: slot.id, reason: "expired" } }),
    );
  });

  it("confirm validates ids: 1-3 distinct UUIDs (422 fields ids)", async () => {
    const t = await aTicket();
    const id = randomUUID();
    for (const ids of [[], [id, id], ["x"], [1], "x", undefined, [randomUUID(), randomUUID(), randomUUID(), randomUUID()]]) {
      const res = await postConfirm({ number: t.number, token: t.token, ids });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "invalid", fields: ["ids"] });
    }
    const res = await postConfirm({ number: t.number, token: "wrong", ids: [id] });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("the 11th confirm of a link in an hour gets 429", async () => {
    const t = await aTicket();
    for (let i = 0; i < 10; i += 1) await confirmFor(t, [randomUUID()]);
    const res = await postConfirm({ number: t.number, token: t.token, ids: [randomUUID()] });
    expect(res.status).toBe(429);
  });
});

describe("slot requests", () => {
  it("Turnstile comes first (422 turnstile), then count (422 fields count), then the link (404)", async () => {
    const t = await aTicket();
    const bad = await postSlots({ number: t.number, token: t.token, count: 1, turnstileToken: "wrong" });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ error: "turnstile" });
    for (const count of [0, 4, 1.5, "1", null, undefined]) {
      const res = await postSlots({ number: t.number, token: t.token, count, turnstileToken: GOOD_CAPTCHA });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "invalid", fields: ["count"] });
    }
    const res = await postSlots({ number: t.number, token: "wrong", count: 1, turnstileToken: GOOD_CAPTCHA });
    expect(res.status).toBe(404);
    expect(await rowsFor(t.id)).toHaveLength(0);
  });

  it("a cross-origin request without the token answers 404 and creates nothing", async () => {
    const t = await aTicket();
    const res = await postSlots(
      { number: t.number, count: 1, turnstileToken: GOOD_CAPTCHA },
      { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(await rowsFor(t.id)).toHaveLength(0);
  });

  it("limits: count 4 is 422, the 21st image of a ticket is 409 limit, the 11th slot request in an hour is 429", async () => {
    const t = await aTicket();
    expect((await slotsFor(t, 4)).status).toBe(422);
    for (let i = 0; i < 6; i += 1) expect((await slotsFor(t, 3)).status).toBe(200); // 18 rows
    const two = await slotsFor(t, 2); // 20 rows
    expect(two.status).toBe(200);
    const over = await slotsFor(t, 1);
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual({ error: "limit" });
    expect(await rowsFor(t.id)).toHaveLength(20);

    const u = await aTicket();
    for (let i = 0; i < 10; i += 1) expect((await slotsFor(u, 1)).status).toBe(200);
    const limited = await slotsFor(u, 1);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    expect(await rowsFor(u.id)).toHaveLength(10);
  });

  it("the rate-limit keys hold the link id, never the raw token", async () => {
    const t = await aTicket();
    await oneSlot(t);
    await confirmFor(t, [randomUUID()]);
    const { data, error } = await db.from("rate_limits").select("key").like("key", `case:%:${t.linkId}`);
    if (error) throw error;
    expect(data.map((r) => r.key).sort()).toEqual([`case:attach:${t.linkId}`, `case:confirm:${t.linkId}`]);
    const { data: all } = await db.from("rate_limits").select("key");
    expect((all ?? []).some((r) => (r.key as string).includes(t.token))).toBe(false);
  });

  it("closed case: slot request answers 409 closed and creates no row", async () => {
    const t = await aTicket({ status: "closed", closed_at: new Date().toISOString() });
    const res = await slotsFor(t, 1);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "closed" });
    expect(await rowsFor(t.id)).toHaveLength(0);
  });

  it("the upload URL points at the quarantine bucket and the response names no path or ticket", async () => {
    const t = await aTicket();
    const res = await slotsFor(t, 1);
    const text = await res.text();
    const { slots } = JSON.parse(text) as { slots: { id: string; uploadUrl: string }[] };
    expect(new URL(slots[0].uploadUrl).pathname).toBe(
      `/storage/v1/object/upload/sign/attachments-incoming/${t.id}/${slots[0].id}`,
    );
    expect(Object.keys(slots[0]).sort()).toEqual(["id", "uploadUrl"]);
  });
});

describe("reply with attachments", () => {
  it("reply refuses another ticket's, another link's or a pending attachment id", async () => {
    const t = await aTicket();
    const other = await aTicket();
    const otherReady = await readyRow(other);
    // another link of the same ticket: a ready row on t's first link, then a reissue
    const oldLinkReady = await readyRow(t);
    const newToken = randomBytes(32).toString("base64url");
    await db.from("case_links").update({ revoked_at: new Date().toISOString() }).eq("id", t.linkId);
    const { data: link } = await db
      .from("case_links")
      .insert({ ticket_id: t.id, token_hash: hashToken(newToken) })
      .select("id")
      .single();
    const t2 = { ...t, token: newToken, linkId: link!.id as string };
    const pending = (await oneSlot(t2)).id;
    const before = (await requesterMessages(t.id)).length;
    for (const id of [otherReady, oldLinkReady, pending]) {
      const res = await replyFor(t2, "hola", [id]);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "invalid", fields: ["attachmentIds"] });
    }
    expect(await requesterMessages(t.id)).toHaveLength(before);
    expect((await row(otherReady)).message_id).toBeNull();
  });

  it("reply validates the shape of attachmentIds", async () => {
    const t = await aTicket();
    const id = randomUUID();
    for (const attachmentIds of ["x", [id, id], ["x"], [randomUUID(), randomUUID(), randomUUID(), randomUUID()], {}, [null]]) {
      const res = await replyFor(t, "hola", attachmentIds);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "invalid", fields: ["attachmentIds"] });
    }
  });

  it("reply with two ready ids links them to the new message", async () => {
    const t = await aTicket();
    const a = await uploadAndConfirm(t, jpegBytes, "image/jpeg");
    const b = await uploadAndConfirm(t, await jpegWithGps(), "image/jpeg");
    const res = await replyFor(t, "Adjunto dos fotos", [a.id, b.id]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const messages = await requesterMessages(t.id);
    const last = messages[messages.length - 1];
    expect(last.body).toBe("Adjunto dos fotos");
    expect((await row(a.id)).message_id).toBe(last.id);
    expect((await row(b.id)).message_id).toBe(last.id);
    expect(await eventsFor(t.id)).toContainEqual(
      expect.objectContaining({ kind: "attachment_added", detail: { count: 2, ids: [a.id, b.id] } }),
    );
  });

  it("reply with images and no text", async () => {
    const t = await aTicket();
    const id = await readyRow(t);
    const res = await replyFor(t, "", [id]);
    expect(res.status).toBe(200);
    const messages = await requesterMessages(t.id);
    const last = messages[messages.length - 1];
    expect(last.body).toBe("");
    expect((await row(id)).message_id).toBe(last.id);

    const blank = await readyRow(t);
    expect((await replyFor(t, " \n ", [blank])).status).toBe(200);
    expect((await requesterMessages(t.id)).at(-1)?.body).toBe("");

    const count = (await requesterMessages(t.id)).length;
    for (const body of ["", "   "]) {
      const r = await replyFor(t, body, []);
      expect(r.status).toBe(422);
      expect(await r.json()).toEqual({ error: "invalid", fields: ["body"] });
      const r2 = await replyFor(t, body);
      expect(r2.status).toBe(422);
    }
    expect((await replyFor(t, "x".repeat(5001), [await readyRow(t)])).status).toBe(422);
    expect(await requesterMessages(t.id)).toHaveLength(count);
  });
});

describe("ATTACHMENTS_ENABLED off", () => {
  it("flag off: slot and confirm routes answer 404 before Turnstile", async () => {
    vi.stubEnv("ATTACHMENTS_ENABLED", "false");
    const t = await aTicket();
    const validBody = { number: t.number, token: t.token, count: 1, ids: [randomUUID()], turnstileToken: GOOD_CAPTCHA };
    const slots = await postSlots(validBody);
    expect(slots.status).toBe(404);
    expect(await slots.json()).toEqual({ error: "not_found" });
    const confirm = await postConfirm(validBody);
    expect(confirm.status).toBe(404);
    expect(await confirm.json()).toEqual({ error: "not_found" });
    expect(siteverifyCalls).toHaveLength(0);
    expect(await rowsFor(t.id)).toHaveLength(0);
    vi.stubEnv("ATTACHMENTS_ENABLED", "");
    expect((await postSlots(validBody)).status).toBe(404);
  });

  it("flag off: reply with attachmentIds is 422; without them it still answers 200", async () => {
    const t = await aTicket();
    const id = await readyRow(t);
    vi.stubEnv("ATTACHMENTS_ENABLED", "false");
    const res = await replyFor(t, "hola", [id]);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "invalid", fields: ["attachmentIds"] });
    expect((await row(id)).message_id).toBeNull();
    expect((await replyFor(t, "hola")).status).toBe(200);
    expect((await replyFor(t, "otra", [])).status).toBe(200);
  });
});
