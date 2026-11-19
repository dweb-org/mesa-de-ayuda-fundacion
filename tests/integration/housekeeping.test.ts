// Daily housekeeping against the local Supabase stack (npm run test:integration).
// Tickets sit a minute either side of every timer; counts are asserted exactly.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/cron/daily/route";
import { drainStorageDeletions } from "@/server/attachment-cleanup";
import { runHousekeeping } from "@/server/housekeeping";
import { getSupabaseAdmin } from "@/server/supabase-admin";

const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = new Date();
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const monthsAgo = (months: number, offsetMs: number) => {
  const d = new Date(NOW);
  d.setUTCMonth(d.getUTCMonth() - months);
  return new Date(d.getTime() - offsetMs).toISOString();
};

const ids: string[] = [];
let seq = 0;
async function ticket(fields: Record<string, unknown>): Promise<string> {
  seq += 1;
  const { data, error } = await db
    .from("tickets")
    .insert({
      source: "reclutamiento",
      sender_kind: "candidate",
      sender_ref: `HK-${run}-${seq}`,
      contact_name: "Persona Prueba",
      contact_email: `hk.${run}@example.org`,
      category: "otro",
      subject: `Asunto ${run}`,
      ...fields,
    })
    .select("id")
    .single();
  if (error) throw error;
  ids.push(data.id);
  return data.id;
}
async function exists(id: string): Promise<boolean> {
  const { data } = await db.from("tickets").select("id").eq("id", id).maybeSingle();
  return data !== null;
}
async function statusOf(id: string): Promise<string | undefined> {
  const { data } = await db.from("tickets").select("status").eq("id", id).maybeSingle();
  return data?.status;
}

async function cleanup() {
  await db.from("tickets").delete().in("id", ids);
  ids.length = 0;
  await db.from("rate_limits").delete().like("key", `hk:${run}:%`);
  await db.from("ticket_events").delete().eq("kind", "housekeeping");
  // Files queued by other suites' cleanups would otherwise count in files_deleted.
  await drainStorageDeletions();
}
beforeEach(cleanup);
afterEach(cleanup);

describe("auto-close", () => {
  it("closes exactly the tickets past each timer", async () => {
    const resolvedOld = await ticket({ status: "resolved", resolved_at: ago(14 * DAY + MIN), last_activity_at: ago(14 * DAY + MIN) });
    const resolvedNew = await ticket({ status: "resolved", resolved_at: ago(14 * DAY - MIN), last_activity_at: ago(14 * DAY - MIN) });
    const waitingOld = await ticket({ status: "waiting_on_requester", last_activity_at: ago(30 * DAY + MIN) });
    const waitingNew = await ticket({ status: "waiting_on_requester", last_activity_at: ago(30 * DAY - MIN) });
    // Ticket states that wait on the owner never close by themselves.
    const newOld = await ticket({ status: "new", last_activity_at: ago(100 * DAY) });
    const staffOld = await ticket({ status: "waiting_on_staff", last_activity_at: ago(100 * DAY) });

    expect(await runHousekeeping(NOW)).toEqual({ closed: 2, deleted: 0, pruned: 0, files_deleted: 0, files_pending: 0 });

    expect(await statusOf(resolvedOld)).toBe("closed");
    expect(await statusOf(waitingOld)).toBe("closed");
    expect(await statusOf(resolvedNew)).toBe("resolved");
    expect(await statusOf(waitingNew)).toBe("waiting_on_requester");
    expect(await statusOf(newOld)).toBe("new");
    expect(await statusOf(staffOld)).toBe("waiting_on_staff");

    const { data: closedRow } = await db.from("tickets").select("closed_at").eq("id", resolvedOld).single();
    expect(closedRow?.closed_at).not.toBeNull();
    const { data: events } = await db.from("ticket_events").select("actor, kind, detail").eq("ticket_id", resolvedOld);
    expect(events).toEqual([
      { actor: "system", kind: "status_changed", detail: { from: "resolved", to: "closed", reason: "auto_close" } },
    ]);
  });

  it("a second run right after the first changes nothing", async () => {
    await ticket({ status: "resolved", resolved_at: ago(15 * DAY), last_activity_at: ago(15 * DAY) });
    await ticket({ status: "new", last_activity_at: monthsAgo(13, 0) });
    expect(await runHousekeeping(NOW)).toEqual({ closed: 1, deleted: 1, pruned: 0, files_deleted: 0, files_pending: 0 });
    expect(await runHousekeeping(NOW)).toEqual({ closed: 0, deleted: 0, pruned: 0, files_deleted: 0, files_pending: 0 });
  });

  it("two runs at once close and delete each ticket only once", async () => {
    for (let i = 0; i < 5; i++) await ticket({ status: "resolved", resolved_at: ago(15 * DAY), last_activity_at: ago(15 * DAY) });
    for (let i = 0; i < 5; i++) await ticket({ status: "new", last_activity_at: monthsAgo(13, 0) });
    const [a, b] = await Promise.all([runHousekeeping(NOW), runHousekeeping(NOW)]);
    expect(a.closed + b.closed).toBe(5);
    expect(a.deleted + b.deleted).toBe(5);
  });
});

describe("retention", () => {
  it("deletes 12 months after closed_at and 12 months after last_activity_at", async () => {
    const closedOld = await ticket({ status: "closed", closed_at: monthsAgo(12, MIN), last_activity_at: new Date(NOW).toISOString() });
    const closedNew = await ticket({ status: "closed", closed_at: monthsAgo(12, -MIN), last_activity_at: new Date(NOW).toISOString() });
    const idleOld = await ticket({ status: "new", last_activity_at: monthsAgo(12, MIN) });
    const idleNew = await ticket({ status: "new", last_activity_at: monthsAgo(12, -MIN) });
    // Deleting takes its messages and events with it.
    await db.from("messages").insert({ ticket_id: idleOld, author: "requester", body: "x" });
    await db.from("ticket_events").insert({ ticket_id: idleOld, actor: "system", kind: "k" });

    expect(await runHousekeeping(NOW)).toEqual({ closed: 0, deleted: 2, pruned: 0, files_deleted: 0, files_pending: 0 });

    expect(await exists(closedOld)).toBe(false);
    expect(await exists(idleOld)).toBe(false);
    expect(await exists(closedNew)).toBe(true);
    expect(await exists(idleNew)).toBe(true);
    const { count: msgs } = await db.from("messages").select("id", { count: "exact", head: true }).eq("ticket_id", idleOld);
    expect(msgs).toBe(0);
  });

  it("deletes a waiting ticket idle over a year instead of closing it", async () => {
    const id = await ticket({ status: "waiting_on_requester", last_activity_at: monthsAgo(12, MIN) });
    expect(await runHousekeeping(NOW)).toEqual({ closed: 0, deleted: 1, pruned: 0, files_deleted: 0, files_pending: 0 });
    expect(await exists(id)).toBe(false);
  });
});

describe("rate limit pruning and the summary event", () => {
  it("prunes windows that started more than a day ago and records one summary", async () => {
    const rows = [
      { key: `hk:${run}:old`, window_start: ago(DAY + MIN), count: 1 },
      { key: `hk:${run}:new`, window_start: ago(DAY - MIN), count: 1 },
    ];
    const { error } = await db.from("rate_limits").insert(rows);
    if (error) throw error;
    await ticket({ status: "resolved", resolved_at: ago(15 * DAY), last_activity_at: ago(15 * DAY) });

    expect(await runHousekeeping(NOW)).toEqual({ closed: 1, deleted: 0, pruned: 1, files_deleted: 0, files_pending: 0 });

    const { data: left } = await db.from("rate_limits").select("key").like("key", `hk:${run}:%`);
    expect(left).toEqual([{ key: `hk:${run}:new` }]);
    const { data: summary } = await db.from("ticket_events").select("ticket_id, actor, detail").eq("kind", "housekeeping");
    expect(summary).toEqual([{ ticket_id: null, actor: "system", detail: { closed: 1, deleted: 0, pruned: 1, files_deleted: 0, files_pending: 0 } }]);
  });
});

describe("GET /api/cron/daily", () => {
  const call = (auth?: string) =>
    GET(new Request("http://localhost/api/cron/daily", { headers: auth ? { authorization: auth } : {} }));
  const saved = process.env.CRON_SECRET;
  afterEach(() => {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  });

  it("401 without or with a wrong bearer, and without CRON_SECRET", async () => {
    process.env.CRON_SECRET = "s3cret-value";
    const id = await ticket({ status: "resolved", resolved_at: ago(15 * DAY), last_activity_at: ago(15 * DAY) });
    for (const auth of [undefined, "Bearer wrong", "Bearer s3cret-valuf", "s3cret-value", "Bearer s3cret-value-longer"]) {
      const res = await call(auth);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(await statusOf(id)).toBe("resolved");

    delete process.env.CRON_SECRET;
    expect((await call("Bearer ")).status).toBe(401);
    expect((await call("Bearer undefined")).status).toBe(401);
    expect(await statusOf(id)).toBe("resolved");
  });

  it("200 with the right bearer: counts only, no-store", async () => {
    process.env.CRON_SECRET = "s3cret-value";
    await ticket({ status: "resolved", resolved_at: ago(15 * DAY), last_activity_at: ago(15 * DAY) });
    const res = await call("Bearer s3cret-value");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ closed: 1, deleted: 0, pruned: 0, files_deleted: 0, files_pending: 0 });
    expect(await (await call("Bearer s3cret-value")).json()).toEqual({ closed: 0, deleted: 0, pruned: 0, files_deleted: 0, files_pending: 0 });
  });
});
