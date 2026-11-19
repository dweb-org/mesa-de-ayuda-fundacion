// Attachment deletion and cleanup against the local Supabase stack (addendum
// §5.4): every ticket deletion path leaves no file behind, a Storage failure
// leaves the paths queued for the daily cron, and the cron removes quarantine
// leftovers. Storage failures are injected through a global fetch stub
// (supabase-js resolves fetch at call time); every other call passes through.
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));

// The erase route drains the queue with next/server after(), once the response
// is out. Outside Next.js the callbacks are collected here and run by runAfter().
const { pending } = vi.hoisted(() => ({ pending: [] as Array<() => unknown> }));
vi.mock("next/server", () => ({
  after: (task: (() => unknown) | Promise<unknown>) => {
    pending.push(typeof task === "function" ? task : () => task);
  },
}));
async function runAfter(): Promise<void> {
  while (pending.length > 0) await pending.shift()!();
}

import { POST as postErase } from "@/app/api/intake/v1/erase/route";
import { removeObjects } from "@/server/attachment-storage";
import { drainStorageDeletions } from "@/server/attachment-cleanup";
import { runHousekeeping } from "@/server/housekeeping";
import { signBody } from "@/server/signing";
import { deleteTicket } from "@/server/staff";
import { getSupabaseAdmin } from "@/server/supabase-admin";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const SECRET = process.env.SUPPORT_SECRET_RECLUTAMIENTO ?? "";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const startedAt = new Date().toISOString();

const webp = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 200, g: 40, b: 40 } } })
  .webp()
  .toBuffer();
const jpeg = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 40, g: 200, b: 40 } } })
  .jpeg()
  .toBuffer();

// Storage failure: the next DELETE of the clean bucket answers 503 once.
const realFetch = globalThis.fetch;
let failCleanDeletes = 0;
let failedCalls = 0;
// A path whose every removal fails: any clean-bucket DELETE naming it answers 500.
let poisonPath: string | null = null;
let poisonCalls = 0;
// Every clean-bucket DELETE fails (Storage down); all clean-bucket DELETEs are counted.
let cleanBucketDown = false;
let cleanDeleteCalls = 0;
const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const isCleanDelete = method === "DELETE" && url.endsWith("/storage/v1/object/attachments");
  if (isCleanDelete && poisonPath && String(init?.body ?? "").includes(poisonPath)) {
    poisonCalls += 1;
    return new Response(JSON.stringify({ statusCode: "500", error: "Internal", message: "fails" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (isCleanDelete) cleanDeleteCalls += 1;
  if (isCleanDelete && cleanBucketDown) {
    return new Response(JSON.stringify({ statusCode: "503", error: "Service Unavailable", message: "down" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (failCleanDeletes > 0 && isCleanDelete) {
    failCleanDeletes -= 1;
    failedCalls += 1;
    return new Response(JSON.stringify({ statusCode: "503", error: "Service Unavailable", message: "down" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  return realFetch(input, init);
});
function failNextStorageDelete(): void {
  failCleanDeletes = 1;
}

let staffDb: SupabaseClient;
const userIds: string[] = [];
const numbers: string[] = [];
const refs: string[] = [];
const eraseRequestIds: string[] = [];

async function signedInStaff(): Promise<SupabaseClient> {
  const email = `staff.del.${run}@example.org`;
  const password = randomBytes(24).toString("base64url");
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  userIds.push(data.user.id);
  const { error: staffError } = await db.from("staff").insert({ user_id: data.user.id });
  if (staffError) throw staffError;
  const client = createClient(URL_, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  return client;
}

let seq = 0;
/**
 * A ticket with one ready, attached attachment (its clean object stored) and
 * one pending attachment (its quarantine upload stored), as the routes leave them.
 */
async function ticketWithAttachments(options: { pendingCreatedAt?: string; pendingClean?: boolean } = {}) {
  seq += 1;
  const senderRef = `MDL-DEL-${run}-${seq}`;
  refs.push(senderRef);
  const { data: ticket, error } = await db
    .from("tickets")
    .insert({
      source: "reclutamiento",
      sender_kind: "candidate",
      sender_ref: senderRef,
      contact_name: "Ana Prueba",
      contact_email: `ana.del.${run}@example.org`,
      category: "otro",
      subject: `Asunto ${run}`,
      status: "waiting_on_staff",
    })
    .select("id, number")
    .single();
  if (error) throw error;
  numbers.push(ticket.number as string);
  const { data: message, error: msgError } = await db
    .from("messages")
    .insert({ ticket_id: ticket.id, author: "requester", body: "Mensaje" })
    .select("id")
    .single();
  if (msgError) throw msgError;
  const { data: link, error: linkError } = await db
    .from("case_links")
    .insert({ ticket_id: ticket.id, token_hash: randomBytes(32).toString("hex") })
    .select("id")
    .single();
  if (linkError) throw linkError;

  const readyPath = `${ticket.id}/${randomUUID()}.webp`;
  const { error: upReady } = await db.storage.from("attachments").upload(readyPath, webp, { contentType: "image/webp" });
  if (upReady) throw upReady;
  const { error: readyError } = await db.from("attachments").insert({
    ticket_id: ticket.id,
    link_id: link.id,
    message_id: message.id,
    storage_path: readyPath,
    status: "ready",
    width: 20,
    height: 20,
    bytes: webp.length,
  });
  if (readyError) throw readyError;

  const pendingId = randomUUID();
  const pendingClean = `${ticket.id}/${randomUUID()}.webp`;
  const pendingIncoming = `${ticket.id}/${pendingId}`;
  const { error: upIncoming } = await db.storage
    .from("attachments-incoming")
    .upload(pendingIncoming, jpeg, { contentType: "image/jpeg" });
  if (upIncoming) throw upIncoming;
  if (options.pendingClean) {
    // A clean object left by a confirm whose result was never recorded.
    const { error: upClean } = await db.storage.from("attachments").upload(pendingClean, webp, { contentType: "image/webp" });
    if (upClean) throw upClean;
  }
  const { error: pendingError } = await db.from("attachments").insert({
    id: pendingId,
    ticket_id: ticket.id,
    link_id: link.id,
    storage_path: pendingClean,
    ...(options.pendingCreatedAt ? { created_at: options.pendingCreatedAt } : {}),
  });
  if (pendingError) throw pendingError;

  return {
    id: ticket.id as string,
    number: ticket.number as string,
    senderRef,
    pendingId,
    readyPath,
    pendingClean,
    pendingIncoming,
  };
}
type Ticket = Awaited<ReturnType<typeof ticketWithAttachments>>;

async function objectExists(bucket: string, path: string): Promise<boolean> {
  const slash = path.lastIndexOf("/");
  const { data, error } = await db.storage
    .from(bucket)
    .list(path.slice(0, slash), { search: path.slice(slash + 1), limit: 10 });
  if (error) throw error;
  return (data ?? []).some((o) => o.name === path.slice(slash + 1));
}

/** Queue rows for this ticket's files. */
async function queued(t: Ticket): Promise<number> {
  const { count, error } = await db
    .from("storage_deletions")
    .select("storage_path", { count: "exact", head: true })
    .like("storage_path", `${t.id}/%`);
  if (error) throw error;
  return count ?? 0;
}

async function queuedRow(path: string) {
  const { data, error } = await db
    .from("storage_deletions")
    .select("bucket, storage_path, attempts")
    .eq("storage_path", path)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function signedEraseFor(t: Ticket): Request {
  const requestId = randomUUID();
  eraseRequestIds.push(requestId);
  const body = JSON.stringify({ request_id: requestId, sender_kind: "candidate", sender_ref: t.senderRef });
  const timestamp = String(Math.floor(Date.now() / 1000));
  return new Request("http://localhost/api/intake/v1/erase", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Source": "reclutamiento",
      "X-Timestamp": timestamp,
      "X-Signature": signBody(SECRET, timestamp, body),
    },
    body,
  });
}

async function erase(t: Ticket): Promise<void> {
  const res = await postErase(signedEraseFor(t));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ deleted: 1 });
  await runAfter();
}

/** A retention run: 400 days on, every ticket's last activity is over 12 months old. */
async function retention(): Promise<void> {
  const summary = await runHousekeeping(new Date(Date.now() + 400 * DAY));
  expect(summary.deleted).toBeGreaterThanOrEqual(1);
}

async function clearQueue(): Promise<void> {
  const { error } = await db.from("storage_deletions").delete().neq("storage_path", "");
  if (error) throw error;
}

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchStub);
  await clearQueue();
  const { error } = await db.from("rate_limits").delete().like("key", "erase:%");
  if (error) throw error;
  staffDb = await signedInStaff();
});

beforeEach(async () => {
  failCleanDeletes = 0;
  failedCalls = 0;
  poisonPath = null;
  poisonCalls = 0;
  cleanBucketDown = false;
  cleanDeleteCalls = 0;
  pending.length = 0;
  vi.unstubAllEnvs();
  vi.stubEnv("ATTACHMENTS_ENABLED", "true");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.from("ticket_events").delete().eq("kind", "housekeeping");
});

afterAll(async () => {
  // Leave the local database and buckets as found.
  await db.from("tickets").delete().in("sender_ref", refs);
  await drainStorageDeletions();
  await clearQueue();
  await db.from("ticket_events").delete().eq("kind", "deleted").in("detail->>number", numbers);
  await db.from("ticket_events").delete().eq("kind", "erase").gte("created_at", startedAt);
  await db.from("ticket_events").delete().eq("kind", "housekeeping");
  await db.from("intake_requests").delete().in("request_id", eraseRequestIds);
  await db.from("rate_limits").delete().like("key", "erase:%");
  for (const id of userIds) await db.auth.admin.deleteUser(id);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("every deletion path", () => {
  for (const [label, remove] of [
    ["Eliminar caso", async (t: Ticket) => expect(await deleteTicket(staffDb, t.number)).toEqual({ ok: true })],
    ["erasure", erase],
    ["retention", async () => retention()],
  ] as const) {
    it(`no file left after ${label}`, async () => {
      const t = await ticketWithAttachments();
      expect(await objectExists("attachments", t.readyPath)).toBe(true);
      expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(true);

      await remove(t);

      expect(await objectExists("attachments", t.readyPath)).toBe(false);
      expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(false);
      expect(await queued(t)).toBe(0);
    });
  }

  it("cleanup runs with the flag off", async () => {
    vi.stubEnv("ATTACHMENTS_ENABLED", "");
    const t = await ticketWithAttachments();
    await retention();
    expect(await objectExists("attachments", t.readyPath)).toBe(false);
    expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(false);
    expect(await queued(t)).toBe(0);
  });
});

describe("Storage failures", () => {
  it("a Storage failure once leaves the paths queued; the next cron run deletes them", async () => {
    const t = await ticketWithAttachments();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    failNextStorageDelete();

    expect(await deleteTicket(staffDb, t.number)).toEqual({ ok: true });

    expect(failedCalls).toBe(1);
    expect(await objectExists("attachments", t.readyPath)).toBe(true);
    expect(await queuedRow(t.readyPath)).toMatchObject({ bucket: "attachments", attempts: 1 });
    expect(await queuedRow(t.pendingClean)).toMatchObject({ bucket: "attachments", attempts: 1 });
    // The quarantine bucket's call succeeded: its file and row are gone.
    expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(false);
    expect(await queuedRow(t.pendingIncoming)).toBeNull();
    // The log names a code and a count only; never a path, id or number.
    const lines = logged.mock.calls.map((c) => c.join(" "));
    expect(lines).toEqual(["cleanup: 2 files not removed from attachments [attachment_storage:unknown]"]);
    for (const line of lines) {
      expect(line).not.toContain(t.id);
      expect(line).not.toContain(t.number);
    }

    const summary = await runHousekeeping(new Date());
    expect(summary.files_deleted).toBeGreaterThanOrEqual(2);
    expect(summary.files_pending).toBe(0);
    expect(await objectExists("attachments", t.readyPath)).toBe(false);
    expect(await queued(t)).toBe(0);
  });

  it("a failing drain does not fail Eliminar caso; it logs the deferral with the number only", async () => {
    const t = await ticketWithAttachments();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    // The queue read itself fails (the database refuses the select).
    const from = db.from.bind(db);
    vi.spyOn(db, "from").mockImplementation(((table: string) => {
      if (table === "storage_deletions") throw new Error("storage_deletions lookup failed: 08006");
      return from(table);
    }) as typeof db.from);

    expect(await deleteTicket(staffDb, t.number)).toEqual({ ok: true });
    expect(logged.mock.calls.map((c) => c.join(" "))).toEqual([`staff: storage cleanup deferred for ${t.number}`]);
    vi.restoreAllMocks();

    expect(await queued(t)).toBe(4);
    await drainStorageDeletions();
    expect(await objectExists("attachments", t.readyPath)).toBe(false);
    expect(await queued(t)).toBe(0);
  });

  it("removing a path that no longer exists counts as deleted", async () => {
    const missing = `${randomUUID()}/${randomUUID()}.webp`;
    // Storage reports no error for a missing object.
    await expect(removeObjects("attachments", [missing])).resolves.toBeUndefined();

    const { error } = await db.from("storage_deletions").insert({ bucket: "attachments", storage_path: missing });
    if (error) throw error;
    expect(await drainStorageDeletions()).toEqual({ deleted: 1, pending: 0 });
    expect(await queuedRow(missing)).toBeNull();
  });
});

describe("draining a large or stuck queue (fix round 1)", () => {
  async function storedClean(): Promise<string> {
    const path = `${randomUUID()}/${randomUUID()}.webp`;
    const { error } = await db.storage.from("attachments").upload(path, webp, { contentType: "image/webp" });
    if (error) throw error;
    return path;
  }

  it("one cron run deletes more than 500 queued paths", async () => {
    const real = [await storedClean(), await storedClean()];
    // 1200 queued paths: 1198 whose objects are already gone, plus 2 real objects queued last.
    const old = new Date(Date.now() - DAY).toISOString();
    const rows = Array.from({ length: 1198 }, () => ({
      bucket: "attachments",
      storage_path: `${randomUUID()}/${randomUUID()}.webp`,
      requested_at: old,
    }));
    for (let i = 0; i < rows.length; i += 400) {
      const { error } = await db.from("storage_deletions").insert(rows.slice(i, i + 400));
      if (error) throw error;
    }
    const { error } = await db.from("storage_deletions").insert(real.map((p) => ({ bucket: "attachments", storage_path: p })));
    if (error) throw error;

    const summary = await runHousekeeping(new Date());

    expect(summary.files_deleted).toBe(1200);
    expect(summary.files_pending).toBe(0);
    for (const path of real) expect(await objectExists("attachments", path)).toBe(false);
  });

  it("a path that keeps failing does not hold back other paths of its bucket", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    poisonPath = `${randomUUID()}/${randomUUID()}.webp`;
    const earlierFailure = await storedClean();
    const fresh = await storedClean();
    const old = new Date(Date.now() - DAY).toISOString();
    const { error } = await db.from("storage_deletions").insert([
      { bucket: "attachments", storage_path: poisonPath, attempts: 3, requested_at: old },
      { bucket: "attachments", storage_path: earlierFailure, attempts: 1, requested_at: old },
      { bucket: "attachments", storage_path: fresh, attempts: 0, requested_at: new Date().toISOString() },
    ]);
    if (error) throw error;

    const summary = await runHousekeeping(new Date());

    expect(poisonCalls).toBeGreaterThanOrEqual(1);
    expect(summary.files_deleted).toBe(2);
    expect(summary.files_pending).toBe(1);
    expect(await objectExists("attachments", fresh)).toBe(false);
    expect(await objectExists("attachments", earlierFailure)).toBe(false);
    expect(await queuedRow(fresh)).toBeNull();
    expect(await queuedRow(earlierFailure)).toBeNull();
    const stuck = await queuedRow(poisonPath);
    expect(stuck?.attempts).toBeGreaterThan(3);
    // Logs: bucket, count and code only.
    for (const line of logged.mock.calls.map((c) => c.join(" "))) {
      expect(line).toMatch(/^cleanup: 1 files not removed from attachments \[attachment_storage:unknown\]$/);
    }

    poisonPath = null;
    await drainStorageDeletions();
  });
});

describe("Storage down (fix round 2)", () => {
  it("with only retried rows queued, a run makes a bounded number of Storage calls and still returns its summary", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const old = new Date(Date.now() - DAY).toISOString();
    const paths = Array.from({ length: 300 }, () => `${randomUUID()}/${randomUUID()}.webp`);
    const { error } = await db
      .from("storage_deletions")
      .insert(paths.map((p) => ({ bucket: "attachments", storage_path: p, attempts: 2, requested_at: old })));
    if (error) throw error;
    cleanBucketDown = true;

    const summary = await runHousekeeping(new Date());

    // One batch: the group call and the first single-path call fail, then the run stops.
    expect(cleanDeleteCalls).toBe(2);
    expect(summary).toMatchObject({ files_deleted: 0, files_pending: 300 });
    const { data: event } = await db.from("ticket_events").select("detail").eq("kind", "housekeeping").single();
    expect(event?.detail).toEqual(summary);
    // Only the path whose own call failed counts an attempt (fix round 3);
    // the 299 the fallback never reached keep theirs.
    const counts = async (attempts: number) => {
      const { count } = await db
        .from("storage_deletions")
        .select("storage_path", { count: "exact", head: true })
        .eq("attempts", attempts);
      return count;
    };
    expect(await counts(3)).toBe(1);
    expect(await counts(2)).toBe(299);
    expect(logged.mock.calls.map((c) => c.join(" "))).toEqual([
      "cleanup: 1 files not removed from attachments [attachment_storage:unknown]",
    ]);

    cleanBucketDown = false;
    expect(await drainStorageDeletions()).toEqual({ deleted: 300, pending: 0 });
  });
});

describe("a poison path with the fewest attempts (fix round 3)", () => {
  it("within 2 cron runs every other retried path of its bucket is deleted; the poison stays queued", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const stored = async () => {
      const path = `${randomUUID()}/${randomUUID()}.webp`;
      const { error } = await db.storage.from("attachments").upload(path, webp, { contentType: "image/webp" });
      if (error) throw error;
      return path;
    };
    const others = [await stored(), await stored(), await stored()];
    poisonPath = `${randomUUID()}/${randomUUID()}.webp`;
    // The poison has the fewest attempts, so it is tried first among the retried rows.
    const { error } = await db.from("storage_deletions").insert([
      { bucket: "attachments", storage_path: poisonPath, attempts: 1, requested_at: new Date(Date.now() - HOUR).toISOString() },
      ...others.map((p) => ({ bucket: "attachments", storage_path: p, attempts: 2, requested_at: new Date(Date.now() - DAY).toISOString() })),
    ]);
    if (error) throw error;

    // Run 1: the group call and the poison's own call fail; only the poison counts the attempt (1 -> 2).
    const first = await runHousekeeping(new Date());
    expect(first).toMatchObject({ files_deleted: 0, files_pending: 4 });
    expect((await queuedRow(poisonPath))?.attempts).toBe(2);
    for (const p of others) expect((await queuedRow(p))?.attempts).toBe(2);

    // Run 2: tied at 2 attempts, the older rows go first; each is removed alone, then the poison fails.
    const second = await runHousekeeping(new Date());
    expect(second).toMatchObject({ files_deleted: 3, files_pending: 1 });
    for (const p of others) {
      expect(await objectExists("attachments", p)).toBe(false);
      expect(await queuedRow(p)).toBeNull();
    }
    expect((await queuedRow(poisonPath))?.attempts).toBeGreaterThanOrEqual(3);

    poisonPath = null;
    await drainStorageDeletions();
  });
});

describe("daily sweep", () => {
  it("cron removes quarantine objects older than 1 hour, including one uploaded after its row was deleted", async () => {
    const t = await ticketWithAttachments();
    expect(await deleteTicket(staffDb, t.number)).toEqual({ ok: true });
    expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(false);
    // The signed upload URL outlives the row (2 hours): the upload lands anyway.
    const { error } = await db.storage
      .from("attachments-incoming")
      .upload(t.pendingIncoming, jpeg, { contentType: "image/jpeg" });
    if (error) throw error;

    // Under an hour old: kept.
    await runHousekeeping(new Date());
    expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(true);

    // Over an hour old: queued and removed.
    const summary = await runHousekeeping(new Date(Date.now() + HOUR + 60_000));
    expect(summary.files_deleted).toBeGreaterThanOrEqual(1);
    expect(summary.files_pending).toBe(0);
    expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(false);
  });

  it("an expired pending row's files go, including a clean object it left", async () => {
    const t = await ticketWithAttachments({ pendingCreatedAt: new Date(Date.now() - HOUR - 60_000).toISOString(), pendingClean: true });
    expect(await objectExists("attachments", t.pendingClean)).toBe(true);

    await runHousekeeping(new Date());

    const { data } = await db.from("attachments").select("id").eq("id", t.pendingId).maybeSingle();
    expect(data).toBeNull();
    expect(await objectExists("attachments", t.pendingClean)).toBe(false);
    expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(false);
    // The ticket and its attached image stay.
    expect(await objectExists("attachments", t.readyPath)).toBe(true);
  });

  it("an unattached ready image is removed after 24 hours", async () => {
    const t = await ticketWithAttachments();
    const { error } = await db
      .from("attachments")
      .update({ message_id: null, created_at: new Date(Date.now() - DAY - 60_000).toISOString() })
      .eq("storage_path", t.readyPath);
    if (error) throw error;

    await runHousekeeping(new Date());

    expect(await objectExists("attachments", t.readyPath)).toBe(false);
    expect(await queued(t)).toBe(0);
  });

  it("the summary event holds counts only", async () => {
    await ticketWithAttachments();
    const summary = await runHousekeeping(new Date(Date.now() + 400 * DAY));
    const { data, error } = await db.from("ticket_events").select("ticket_id, actor, detail").eq("kind", "housekeeping");
    if (error) throw error;
    expect(data).toHaveLength(1);
    const [event] = data;
    expect(event.ticket_id).toBeNull();
    expect(event.actor).toBe("system");
    expect(Object.keys(event.detail).sort()).toEqual(["closed", "deleted", "files_deleted", "files_pending", "pruned"]);
    expect(Object.values(event.detail).every((v) => Number.isInteger(v))).toBe(true);
    expect(event.detail).toEqual(summary);
  });
});
