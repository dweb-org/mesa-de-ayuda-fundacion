// Images sent with a new case (plan 2026-12-01, TASK-026), against the local
// Supabase stack (npm run test:integration): the signed case asks for slots,
// the test PUTs real files to them, and the signed confirm checks them and
// attaches the ready ones to the case's first message. Mail is stubbed and the
// after() callbacks are collected, as in intake.test.ts.
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));

const { pending } = vi.hoisted(() => ({ pending: [] as Array<() => unknown> }));
vi.mock("next/server", () => ({
  after: (task: (() => unknown) | Promise<unknown>) => {
    pending.push(typeof task === "function" ? task : () => task);
  },
}));

async function runAfter(): Promise<void> {
  while (pending.length > 0) await pending.shift()!();
}

import { POST as postConfirmRoute } from "@/app/api/intake/v1/attachments/confirm/route";
import { POST as postCaseRoute } from "@/app/api/intake/v1/cases/route";
import { POST as postEraseRoute } from "@/app/api/intake/v1/erase/route";
import { signBody, type Source } from "@/server/signing";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { pngBytes } from "../fixtures/images";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const SECRETS: Record<Source, string> = {
  reclutamiento: process.env.SUPPORT_SECRET_RECLUTAMIENTO ?? "",
  voluntariado: process.env.SUPPORT_SECRET_VOLUNTARIADO ?? "",
};

function signed(path: string, body: unknown, source: Source = "reclutamiento", secret = SECRETS[source]): Request {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Source": source,
      "X-Timestamp": timestamp,
      "X-Signature": signBody(secret, timestamp, raw),
    },
    body: raw,
  });
}

// Rows this run leaves behind outside its tickets.
const requestIds: string[] = [];
const ticketIds: string[] = [];
const visitorRefs: string[] = [];
const eraseEventIds: string[] = [];

let seq = 0;
/** A signed new case with `attachments` images; its number, upload slots and ticket id. */
async function aCaseWithImages(attachments: number, overrides: Record<string, unknown> = {}) {
  seq += 1;
  const requestId = randomUUID();
  requestIds.push(requestId);
  const res = await postCaseRoute(
    signed("/api/intake/v1/cases", {
      request_id: requestId,
      sender_kind: "candidate",
      sender_ref: `MDL-IA-${run}-${seq}`,
      name: "Ana Prueba",
      email: `ana.${run}@example.org`,
      category: "sitio",
      subject: "Pantallazo del error",
      message: `Texto del caso ${run}`,
      attachments,
      ...overrides,
    }),
  );
  expect(res.status).toBe(201);
  await runAfter();
  const body = (await res.json()) as { number: string; uploads: { id: string; uploadUrl: string }[] };
  expect(body.uploads).toHaveLength(attachments);
  const { data: ticket, error } = await db.from("tickets").select("id").eq("number", body.number).single();
  if (error) throw error;
  ticketIds.push(ticket.id as string);
  return { number: body.number, uploads: body.uploads, ticketId: ticket.id as string };
}

/** The site's PUT, as the browser's on the case page: no apikey, no Supabase client. */
async function put(uploadUrl: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const res = await fetch(uploadUrl, {
    method: "PUT",
    body: bytes as Uint8Array<ArrayBuffer>,
    headers: { "content-type": contentType, "x-upsert": "false" },
  });
  expect(res.ok).toBe(true);
}

const confirm = (body: unknown, source: Source = "reclutamiento", secret?: string) =>
  postConfirmRoute(signed("/api/intake/v1/attachments/confirm", body, source, secret));

async function firstMessageId(ticketId: string): Promise<string> {
  const { data, error } = await db
    .from("messages")
    .select("id")
    .eq("ticket_id", ticketId)
    .eq("internal", false)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .single();
  if (error) throw error;
  return data.id as string;
}

async function rowsOf(ticketId: string) {
  const { data, error } = await db
    .from("attachments")
    .select("id, status, message_id, storage_path")
    .eq("ticket_id", ticketId);
  if (error) throw error;
  return data ?? [];
}

async function addedEvents(ticketId: string) {
  const { data, error } = await db
    .from("ticket_events")
    .select("actor, detail")
    .eq("ticket_id", ticketId)
    .eq("kind", "attachment_added");
  if (error) throw error;
  return data ?? [];
}

beforeAll(async () => {
  const { error } = await db.from("rate_limits").delete().neq("key", "");
  if (error) throw error;
});

beforeEach(() => {
  pending.length = 0;
  vi.stubEnv("ATTACHMENTS_ENABLED", "true");
  vi.stubEnv("HEIC_ENABLED", "false");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  // Objects first (a ticket's rows cascade), then rows; leave the stack as found.
  for (const id of ticketIds) {
    const rows = await rowsOf(id);
    await db.storage.from("attachments").remove(rows.map((r) => r.storage_path as string));
    await db.storage.from("attachments-incoming").remove(rows.map((r) => `${id}/${r.id}`));
  }
  const results = [
    await db.from("tickets").delete().like("sender_ref", `MDL-IA-${run}-%`),
    await db.from("tickets").delete().in("sender_ref", visitorRefs),
    await db.from("ticket_events").delete().in("id", eraseEventIds),
    await db.from("intake_requests").delete().in("request_id", requestIds),
    await db.from("rate_limits").delete().neq("key", ""),
  ];
  for (const id of ticketIds) {
    results.push(await db.from("storage_deletions").delete().like("storage_path", `${id}/%`));
  }
  for (const { error } of results) if (error) throw error;
});

describe("POST /api/intake/v1/attachments/confirm", () => {
  it("confirmed images are ready and attached to the first message", async () => {
    const c = await aCaseWithImages(2);
    for (const u of c.uploads) await put(u.uploadUrl, pngBytes, "image/png");
    const ids = c.uploads.map((u) => u.id);

    const res = await confirm({ number: c.number, ids });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ready: ids, rejected: [] });

    const first = await firstMessageId(c.ticketId);
    const rows = await rowsOf(c.ticketId);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ status: "ready", message_id: first });
    expect(await addedEvents(c.ticketId)).toEqual([
      { actor: "reclutamiento", detail: { count: 2, ids: expect.arrayContaining(ids) } },
    ]);
  });

  it("a non-image upload is rejected and attached to nothing", async () => {
    const c = await aCaseWithImages(2);
    await put(c.uploads[0].uploadUrl, pngBytes, "image/png");
    await put(c.uploads[1].uploadUrl, Buffer.from("<html><script>alert(1)</script></html>"), "image/png");
    const [good, bad] = c.uploads.map((u) => u.id);

    const res = await confirm({ number: c.number, ids: [good, bad] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ready: [good], rejected: [bad] });

    const rows = new Map((await rowsOf(c.ticketId)).map((r) => [r.id as string, r]));
    expect(rows.get(bad)).toMatchObject({ status: "rejected", message_id: null });
    expect(rows.get(good)).toMatchObject({ status: "ready", message_id: await firstMessageId(c.ticketId) });
    expect(await addedEvents(c.ticketId)).toEqual([{ actor: "reclutamiento", detail: { count: 1, ids: [good] } }]);
  });

  it("another source's number answers 404 and changes nothing", async () => {
    const c = await aCaseWithImages(1);
    await put(c.uploads[0].uploadUrl, pngBytes, "image/png");

    const res = await confirm({ number: c.number, ids: [c.uploads[0].id] }, "voluntariado");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(await rowsOf(c.ticketId)).toEqual([expect.objectContaining({ status: "pending", message_id: null })]);
    expect(await addedEvents(c.ticketId)).toEqual([]);
  });

  it("a second confirm of the same ids lists them ready and the count of attached rows is unchanged", async () => {
    const c = await aCaseWithImages(2);
    for (const u of c.uploads) await put(u.uploadUrl, pngBytes, "image/png");
    const ids = c.uploads.map((u) => u.id);
    expect((await confirm({ number: c.number, ids })).status).toBe(200);

    const again = await confirm({ number: c.number, ids });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ready: ids, rejected: [] });

    const first = await firstMessageId(c.ticketId);
    const attached = (await rowsOf(c.ticketId)).filter((r) => r.message_id === first);
    expect(attached).toHaveLength(2);
    expect(await addedEvents(c.ticketId)).toHaveLength(1);
  });

  it("the flag off answers 404", async () => {
    const c = await aCaseWithImages(1);
    vi.stubEnv("ATTACHMENTS_ENABLED", "false");
    const res = await confirm({ number: c.number, ids: [c.uploads[0].id] });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(await rowsOf(c.ticketId)).toEqual([expect.objectContaining({ status: "pending" })]);
  });

  it("a bad signature answers 401", async () => {
    const c = await aCaseWithImages(1);
    const res = await confirm({ number: c.number, ids: [c.uploads[0].id] }, "reclutamiento", "wrong-secret");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
    expect(await rowsOf(c.ticketId)).toEqual([expect.objectContaining({ status: "pending" })]);
  });

  it("ids that are not 1-3 distinct UUIDs answer 422 with the field name only", async () => {
    const c = await aCaseWithImages(1);
    const id = c.uploads[0].id;
    for (const ids of [[], [id, id], ["not-a-uuid"], [randomUUID(), randomUUID(), randomUUID(), randomUUID()], "x"]) {
      const res = await confirm({ number: c.number, ids });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "invalid", fields: ["ids"] });
    }
  });

  it("an unknown number answers 404", async () => {
    const res = await confirm({ number: "SOP-999999", ids: [randomUUID()] });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("a number that is not SOP-NNNNNN answers 404", async () => {
    for (const number of ["sop-000123", "SOP-0001234", "SOP-12345", " SOP-000123", 123, null]) {
      const res = await confirm({ number, ids: [randomUUID()] });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("images that would put a fourth image on the first message are all rejected and attached to nothing", async () => {
    const c = await aCaseWithImages(3);
    for (const u of c.uploads) await put(u.uploadUrl, pngBytes, "image/png");
    const ids = c.uploads.map((u) => u.id);
    const first = await firstMessageId(c.ticketId);
    const { data: link, error: linkError } = await db
      .from("case_links")
      .select("id")
      .eq("ticket_id", c.ticketId)
      .single();
    if (linkError) throw linkError;
    // As if one image had already reached the first message (rows the case page made share the link).
    const { error } = await db.from("attachments").insert({
      ticket_id: c.ticketId,
      link_id: link.id,
      message_id: first,
      storage_path: `${c.ticketId}/earlier-${randomUUID()}.webp`,
      status: "ready",
      width: 1,
      height: 1,
      bytes: 1,
    });
    if (error) throw error;

    const res = await confirm({ number: c.number, ids });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ready: [], rejected: ids });
    const rows = (await rowsOf(c.ticketId)).filter((r) => ids.includes(r.id as string));
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r).toMatchObject({ status: "ready", message_id: null });
    expect(await addedEvents(c.ticketId)).toEqual([]);
  });

  it("an image a reply takes between the check and the attach is rejected, never reported ready", async () => {
    const c = await aCaseWithImages(1);
    await put(c.uploads[0].uploadUrl, pngBytes, "image/png");
    const id = c.uploads[0].id;
    const { data: reply, error } = await db
      .from("messages")
      .insert({ ticket_id: c.ticketId, author: "requester", body: "Respuesta", internal: false })
      .select("id")
      .single();
    if (error) throw error;
    // As if the sender's case-page reply attached the image just before the attach runs.
    const realRpc = db.rpc.bind(db);
    vi.spyOn(db, "rpc").mockImplementation((async (fn: string, args?: Record<string, unknown>) => {
      if (fn === "attach_to_first_message") {
        const { error: takeError } = await db.from("attachments").update({ message_id: reply.id }).eq("id", id);
        if (takeError) throw takeError;
      }
      return realRpc(fn, args);
    }) as unknown as typeof db.rpc);

    const res = await confirm({ number: c.number, ids: [id] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ready: [], rejected: [id] });
    expect(await rowsOf(c.ticketId)).toEqual([expect.objectContaining({ status: "ready", message_id: reply.id })]);
    expect(await addedEvents(c.ticketId)).toEqual([]);
  });

  /** Fills a fixed-window limit for the current and the next window, so a boundary cannot reset it. */
  async function fillLimit(key: string, limit: number, windowSeconds: number): Promise<void> {
    const start = Math.floor(Date.now() / 1000 / windowSeconds) * windowSeconds;
    const { error } = await db.from("rate_limits").upsert(
      [start, start + windowSeconds].map((s) => ({ key, window_start: new Date(s * 1000).toISOString(), count: limit })),
      { onConflict: "key,window_start" },
    );
    if (error) throw error;
  }

  it("over the per-source limit answers 429 and checks nothing", async () => {
    const c = await aCaseWithImages(1);
    await put(c.uploads[0].uploadUrl, pngBytes, "image/png");
    await fillLimit("confirm:source:reclutamiento", 60, 60);
    try {
      const res = await confirm({ number: c.number, ids: [c.uploads[0].id] });
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({ error: "rate_limited" });
      expect(await rowsOf(c.ticketId)).toEqual([expect.objectContaining({ status: "pending", message_id: null })]);
    } finally {
      await db.from("rate_limits").delete().eq("key", "confirm:source:reclutamiento");
    }
  });

  it("over the per-link confirm limit answers 429 and checks nothing", async () => {
    const c = await aCaseWithImages(1);
    await put(c.uploads[0].uploadUrl, pngBytes, "image/png");
    const { data: link, error } = await db.from("case_links").select("id").eq("ticket_id", c.ticketId).single();
    if (error) throw error;
    await fillLimit(`case:confirm:${link.id}`, 10, 3600);
    const res = await confirm({ number: c.number, ids: [c.uploads[0].id] });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited" });
    expect(await rowsOf(c.ticketId)).toEqual([expect.objectContaining({ status: "pending", message_id: null })]);
  });

  it("a failure answers 500 and logs a code only", async () => {
    const c = await aCaseWithImages(1);
    await put(c.uploads[0].uploadUrl, pngBytes, "image/png");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const realRpc = db.rpc.bind(db);
    vi.spyOn(db, "rpc").mockImplementation(((fn: string, args?: Record<string, unknown>) =>
      fn === "attach_to_first_message"
        ? Promise.resolve({ data: null, error: { code: "XX000", message: "boom" } })
        : realRpc(fn, args)) as typeof db.rpc);

    const res = await confirm({ number: c.number, ids: [c.uploads[0].id] });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal" });
    const lines = logged.mock.calls.map((args) => args.map(String).join(" "));
    expect(lines).toEqual(["intake: confirm failed (reclutamiento) [attach_to_first_message:XX000]"]);
  });
});

describe("POST /api/intake/v1/erase with images", () => {
  it("erasing a visitor after its images were confirmed removes the rows and queues their files", async () => {
    const visitorRef = randomBytes(32).toString("hex");
    visitorRefs.push(visitorRef);
    const c = await aCaseWithImages(2, { sender_kind: "visitor", sender_ref: visitorRef });
    for (const u of c.uploads) await put(u.uploadUrl, pngBytes, "image/png");
    const ids = c.uploads.map((u) => u.id);
    expect(await (await confirm({ number: c.number, ids })).json()).toEqual({ ready: ids, rejected: [] });
    const paths = (await rowsOf(c.ticketId)).map((r) => r.storage_path as string);
    expect(paths).toHaveLength(2);

    const erase = { request_id: randomUUID(), sender_kind: "visitor", sender_ref: visitorRef };
    requestIds.push(erase.request_id);
    const res = await postEraseRoute(signed("/api/intake/v1/erase", erase));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    const { data: events } = await db
      .from("ticket_events")
      .select("id")
      .is("ticket_id", null)
      .eq("kind", "erase")
      .order("created_at", { ascending: false })
      .limit(1);
    eraseEventIds.push(...(events ?? []).map((e) => e.id as string));

    expect(await rowsOf(c.ticketId)).toEqual([]);
    const { data: queued, error } = await db
      .from("storage_deletions")
      .select("bucket, storage_path")
      .like("storage_path", `${c.ticketId}/%`);
    if (error) throw error;
    for (const path of paths) expect(queued).toContainEqual({ bucket: "attachments", storage_path: path });
    for (const id of ids) {
      expect(queued).toContainEqual({ bucket: "attachments-incoming", storage_path: `${c.ticketId}/${id}` });
    }

    // The route drains the queue after the response: the clean files are gone.
    await runAfter();
    for (const path of paths) {
      const { data } = await db.storage.from("attachments").download(path);
      expect(data).toBeNull();
    }
  });
});
