// Runs against the local Supabase stack (npm run test:integration). Mail is stubbed.
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));

// The intake route sends its emails with next/server after(), once the
// response is out. Outside Next.js the callbacks are collected here, and each
// test runs them with runAfter(), as the platform would after responding.
const { pending } = vi.hoisted(() => ({ pending: [] as Array<() => unknown> }));
vi.mock("next/server", () => ({
  after: (task: (() => unknown) | Promise<unknown>) => {
    pending.push(typeof task === "function" ? task : () => task);
  },
}));

async function runAfter(): Promise<void> {
  while (pending.length > 0) await pending.shift()!();
}

import { POST as postCase } from "@/app/api/intake/v1/cases/route";
import { POST as postErase } from "@/app/api/intake/v1/erase/route";
import { findIntakeLink } from "@/server/case-access";
import { sendMail } from "@/server/mail";
import { signBody } from "@/server/signing";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hashToken } from "@/server/tokens";

const mail = vi.mocked(sendMail);
const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const SECRET = process.env.SUPPORT_SECRET_RECLUTAMIENTO ?? "";

function signed(path: string, body: string, secret = SECRET): Request {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Source": "reclutamiento",
      "X-Timestamp": timestamp,
      "X-Signature": signBody(secret, timestamp, body),
    },
    body,
  });
}

// Case request_ids of this run: their intake_requests rows outlive the tickets.
const caseRequestIds: string[] = [];

function aCase(senderRef: string, overrides: Record<string, unknown> = {}) {
  const requestId = randomUUID();
  caseRequestIds.push(requestId);
  return {
    request_id: requestId,
    sender_kind: "candidate",
    sender_ref: senderRef,
    name: "Ana Prueba",
    email: `ana.${run}@example.org`,
    category: "postulacion",
    subject: "No puedo subir mi CV",
    message: `Texto del caso ${run}: <script>alert(1)</script> 👋🏽`,
    context: "Vacante: Coordinación",
    ...overrides,
  };
}

async function ticketsOf(senderRef: string) {
  const { data, error } = await db
    .from("tickets")
    .select("id, number, notify_failed_at")
    .eq("source", "reclutamiento")
    .eq("sender_ref", senderRef);
  if (error) throw error;
  return data;
}

async function countWhere(table: string, column: string, value: string): Promise<number> {
  const { count, error } = await db.from(table).select("*", { count: "exact", head: true }).eq(column, value);
  if (error) throw error;
  return count ?? 0;
}

beforeAll(async () => {
  // Earlier local runs must not leave this run over a limit.
  const { error } = await db.from("rate_limits").delete().neq("key", "");
  if (error) throw error;
});

// Rows this run leaves without a ticket (the erase audit event and request).
const eraseEventIds: string[] = [];
const eraseRequestIds: string[] = [];
// Visitor refs are 64-character hex, so the MDL-run prefix cleanup misses them.
const visitorRefs: string[] = [];
// Tickets that got pending upload rows: deleting them queues their object paths.
const slotTicketIds: string[] = [];

afterAll(async () => {
  // Leave the local database as found: the pgTAP tests count rows and restart the sequence.
  // One after the other: run in parallel, the tickets and intake_requests deletes can deadlock.
  const results = [
    await db.from("tickets").delete().like("sender_ref", `MDL-${run}-%`),
    await db.from("tickets").delete().in("sender_ref", visitorRefs),
    await db.from("ticket_events").delete().in("id", eraseEventIds),
    await db.from("intake_requests").delete().in("request_id", [...eraseRequestIds, ...caseRequestIds]),
    await db.from("rate_limits").delete().neq("key", ""),
  ];
  for (const id of slotTicketIds) {
    results.push(await db.from("storage_deletions").delete().like("storage_path", `${id}/%`));
  }
  for (const { error } of results) if (error) throw error;
});

beforeEach(() => {
  pending.length = 0;
  mail.mockReset();
  mail.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/intake/v1/cases", () => {
  const ref = `MDL-${run}-NEW`;
  const input = aCase(ref);
  let number = "";

  it("creates the ticket, first message, link and event, and mails the sender and the owner after responding", async () => {
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(input)));
    expect(res.status).toBe(201);
    // The response did not wait for the emails: none was tried yet, and the
    // ticket is still marked "correo no enviado".
    expect(mail).not.toHaveBeenCalled();
    expect((await ticketsOf(ref))[0].notify_failed_at).not.toBeNull();
    await runAfter();
    const text = await res.text();
    const body = JSON.parse(text);
    expect(Object.keys(body)).toEqual(["number", "uploads"]);
    expect(body.uploads).toEqual([]);
    expect(body.number).toMatch(/^SOP-\d{6}$/);
    for (const value of [input.name, input.email, input.subject, input.message, ref]) {
      expect(text).not.toContain(value);
    }
    number = body.number;

    const [ticket] = await ticketsOf(ref);
    expect(ticket.number).toBe(number);
    const { data: messages } = await db.from("messages").select("author, body, internal").eq("ticket_id", ticket.id);
    expect(messages).toEqual([{ author: "requester", body: input.message, internal: false }]);
    const { data: links } = await db.from("case_links").select("token_hash").eq("ticket_id", ticket.id);
    expect(links).toHaveLength(1);
    expect(await countWhere("ticket_events", "ticket_id", ticket.id)).toBe(1);
    // Marked at creation, cleared only once the sender's email went out.
    expect(ticket.notify_failed_at).toBeNull();

    expect(mail).toHaveBeenCalledTimes(2);
    const toSender = mail.mock.calls.find(([to]) => to === input.email);
    const toOwner = mail.mock.calls.find(([to]) => to === process.env.OWNER_NOTIFY_EMAIL);
    expect(toSender).toBeDefined();
    expect(toOwner).toBeDefined();

    const [, senderSubject, senderText] = toSender!;
    const link = senderText.match(/(\S+\/c\/SOP-\d{6}#k=([A-Za-z0-9_-]{43}))/);
    expect(link?.[1].startsWith(`${process.env.APP_URL}/c/${number}#k=`)).toBe(true);
    expect(hashToken(link![2])).toBe(links![0].token_hash);
    expect(senderSubject + senderText).not.toContain(input.message);

    const [, ownerSubject, ownerText] = toOwner!;
    expect(ownerSubject).toBe(`Nuevo caso ${number} (Reclutamiento)`);
    expect(ownerText).toContain(number);
    for (const value of [input.name, input.email, input.message, input.subject, ref]) {
      expect(ownerSubject + ownerText).not.toContain(value);
    }
  });

  it("Review Focus 1: the same request_id again returns 200, the same number and sends no mail", async () => {
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(input)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ number, uploads: [] });
    expect(pending).toHaveLength(0);
    await runAfter();
    expect(mail).not.toHaveBeenCalled();
    expect(await ticketsOf(ref)).toHaveLength(1);
  });

  it("Review Focus 5: when mail fails the ticket is still created (201) and notify_failed_at is set", async () => {
    mail.mockRejectedValue(new Error(`SMTP down for ana.${run}@example.org`));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failRef = `MDL-${run}-SMTP`;
    const failing = aCase(failRef);

    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(failing)));
    expect(res.status).toBe(201);
    const { number: failedNumber } = await res.json();
    await runAfter();
    expect(mail).toHaveBeenCalled();

    const [ticket] = await ticketsOf(failRef);
    expect(ticket.number).toBe(failedNumber);
    expect(ticket.notify_failed_at).not.toBeNull();

    // Logs name only the ticket number and source.
    const lines = logged.mock.calls.map((args) => args.map(String).join(" "));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toContain(failedNumber);
      for (const value of [failing.name, failing.email, failing.message, failing.subject, failRef, "SMTP down"]) {
        expect(line).not.toContain(value);
      }
    }
  });

  it("Review Focus 5: a sender mail that never resolves leaves notify_failed_at set; the response never waits for it", async () => {
    process.env.MAIL_SEND_BUDGET_MS = "200";
    const hangRef = `MDL-${run}-HANG`;
    const hanging = aCase(hangRef);
    mail.mockImplementation((to) => (to === hanging.email ? new Promise<void>(() => {}) : Promise.resolve()));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const started = Date.now();
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(hanging)));
    expect(res.status).toBe(201);
    expect(Date.now() - started).toBeLessThan(5000);
    // The after-callback is bounded by the send budget.
    const sending = Date.now();
    await runAfter();
    expect(Date.now() - sending).toBeLessThan(2000);
    const [ticket] = await ticketsOf(hangRef);
    expect(ticket.notify_failed_at).not.toBeNull();
    delete process.env.MAIL_SEND_BUDGET_MS;
  });

  it("a malformed MAIL_SEND_BUDGET_MS counts as a failed send: the after-callback does not throw and the mark stays set", async () => {
    process.env.MAIL_SEND_BUDGET_MS = "abc";
    const badRef = `MDL-${run}-BADBUDGET`;
    mail.mockImplementation(() => Promise.resolve());
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(badRef))));
      expect(res.status).toBe(201);
      await expect(runAfter()).resolves.not.toThrow();
      const [ticket] = await ticketsOf(badRef);
      expect(ticket.notify_failed_at).not.toBeNull();
      expect(mail).not.toHaveBeenCalled();
    } finally {
      delete process.env.MAIL_SEND_BUDGET_MS;
    }
  });

  it("an owner notice failure neither sets nor clears the sender flag", async () => {
    const ownerRef = `MDL-${run}-OWNER`;
    mail.mockImplementation((to) =>
      to === process.env.OWNER_NOTIFY_EMAIL ? Promise.reject(new Error("owner down")) : Promise.resolve(),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(ownerRef))));
    expect(res.status).toBe(201);
    await runAfter();
    const [ticket] = await ticketsOf(ownerRef);
    expect(ticket.notify_failed_at).toBeNull();
  });

  it("Review Focus 4: an over-limit message gets 422 and creates no ticket", async () => {
    const longRef = `MDL-${run}-LONG`;
    const long = aCase(longRef, { message: "a".repeat(5001) });
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(long)));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "invalid", fields: ["message"] });
    expect(await ticketsOf(longRef)).toHaveLength(0);
    await runAfter();
    expect(mail).not.toHaveBeenCalled();
  });

  it("refuses a bad signature with 401 and creates nothing", async () => {
    const badRef = `MDL-${run}-SIG`;
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(badRef)), "wrong-secret"));
    expect(res.status).toBe(401);
    expect(await ticketsOf(badRef)).toHaveLength(0);
  });

  it("refuses a body that is not JSON with 422", async () => {
    const res = await postCase(signed("/api/intake/v1/cases", "not json"));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "invalid", fields: [] });
  });

  it("Review Focus 1 at the limit: a repeat of the 5th case still gets 200 and no mail; a 6th new case gets 429", async () => {
    const edgeRef = `MDL-${run}-EDGE`;
    let fifth = aCase(edgeRef);
    let fifthNumber = "";
    for (let i = 0; i < 5; i++) {
      fifth = aCase(edgeRef);
      const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(fifth)));
      expect(res.status).toBe(201);
      fifthNumber = (await res.json()).number;
    }
    await runAfter();
    mail.mockClear();

    const repeat = await postCase(signed("/api/intake/v1/cases", JSON.stringify(fifth)));
    expect(repeat.status).toBe(200);
    await runAfter();
    expect(await repeat.json()).toEqual({ number: fifthNumber, uploads: [] });
    expect(mail).not.toHaveBeenCalled();

    const sixth = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(edgeRef))));
    expect(sixth.status).toBe(429);
    expect(await ticketsOf(edgeRef)).toHaveLength(5);
  });

  it("refuses a 6th case in an hour for the same sender_ref with 429", async () => {
    const busyRef = `MDL-${run}-BUSY`;
    for (let i = 0; i < 5; i++) {
      const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(busyRef))));
      expect(res.status).toBe(201);
    }
    const sixth = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(busyRef))));
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toEqual({ error: "rate_limited" });
    expect(await ticketsOf(busyRef)).toHaveLength(5);
  });
});

describe("POST /api/intake/v1/cases: upload slots", () => {
  async function ticketWithLink(senderRef: string) {
    const [ticket] = await ticketsOf(senderRef);
    const { data: links, error } = await db.from("case_links").select("id").eq("ticket_id", ticket.id);
    if (error) throw error;
    return { ticketId: ticket.id as string, linkIds: (links ?? []).map((l) => l.id as string) };
  }

  async function attachmentRows(ticketId: string) {
    const { data, error } = await db.from("attachments").select("id, link_id, status").eq("ticket_id", ticketId);
    if (error) throw error;
    return data ?? [];
  }

  beforeEach(() => {
    vi.stubEnv("ATTACHMENTS_ENABLED", "true");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("a new case with attachments: 2 answers two upload slots on its intake link", async () => {
    const slotRef = `MDL-${run}-SLOTS`;
    const withImages = aCase(slotRef, { attachments: 2 });
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(withImages)));
    expect(res.status).toBe(201);
    await runAfter();
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["number", "uploads"]);
    expect(body.uploads).toHaveLength(2);
    for (const upload of body.uploads) {
      expect(Object.keys(upload)).toEqual(["id", "uploadUrl"]);
      expect(typeof upload.uploadUrl).toBe("string");
    }

    const { ticketId, linkIds } = await ticketWithLink(slotRef);
    slotTicketIds.push(ticketId);
    expect(linkIds).toHaveLength(1);
    const rows = await attachmentRows(ticketId);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ link_id: linkIds[0], status: "pending" });
    expect(rows.map((r) => r.id).sort()).toEqual(body.uploads.map((u: { id: string }) => u.id).sort());
  });

  it("findIntakeLink: the oldest non-revoked link of that number and source only", async () => {
    const linkRef = `MDL-${run}-LINK`;
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(linkRef))));
    expect(res.status).toBe(201);
    const { number } = await res.json();
    const { ticketId, linkIds } = await ticketWithLink(linkRef);
    slotTicketIds.push(ticketId);

    expect((await findIntakeLink("reclutamiento", number))?.linkId).toBe(linkIds[0]);
    expect(await findIntakeLink("voluntariado", number)).toBeNull();
    expect(await findIntakeLink("reclutamiento", "SOP-999999")).toBeNull();

    // A newer link does not replace the intake link; once that one is revoked, the next oldest is used.
    const later = new Date(Date.now() + 60_000).toISOString();
    const { data: newer, error } = await db
      .from("case_links")
      .insert({ ticket_id: ticketId, token_hash: hashToken(randomBytes(32).toString("base64url")), created_at: later })
      .select("id")
      .single();
    if (error) throw error;
    expect((await findIntakeLink("reclutamiento", number))?.linkId).toBe(linkIds[0]);
    await db.from("case_links").update({ revoked_at: new Date().toISOString() }).eq("id", linkIds[0]);
    expect((await findIntakeLink("reclutamiento", number))?.linkId).toBe(newer.id);
    await db.from("case_links").update({ revoked_at: new Date().toISOString() }).eq("id", newer.id);
    expect(await findIntakeLink("reclutamiento", number)).toBeNull();
  });

  it("a repeat of the same request_id answers uploads: [] and creates no row", async () => {
    const repeatRef = `MDL-${run}-SLOTREP`;
    const first = aCase(repeatRef);
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(first)));
    expect(res.status).toBe(201);
    const { number } = await res.json();
    const { ticketId } = await ticketWithLink(repeatRef);
    slotTicketIds.push(ticketId);

    // The retry asks for images; it is answered from the stored result and creates nothing.
    const again = await postCase(signed("/api/intake/v1/cases", JSON.stringify({ ...first, attachments: 3 })));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ number, uploads: [] });
    expect(await attachmentRows(ticketId)).toHaveLength(0);
  });

  it("attachments with the flag off creates the case and answers uploads: []", async () => {
    vi.stubEnv("ATTACHMENTS_ENABLED", "false");
    const offRef = `MDL-${run}-SLOTOFF`;
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(offRef, { attachments: 2 }))));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.uploads).toEqual([]);
    const { ticketId } = await ticketWithLink(offRef);
    slotTicketIds.push(ticketId);
    expect(await attachmentRows(ticketId)).toHaveLength(0);
  });

  it("a case without attachments answers uploads: []", async () => {
    const noneRef = `MDL-${run}-SLOTNONE`;
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(noneRef))));
    expect(res.status).toBe(201);
    expect((await res.json()).uploads).toEqual([]);
    const { ticketId } = await ticketWithLink(noneRef);
    slotTicketIds.push(ticketId);
    expect(await attachmentRows(ticketId)).toHaveLength(0);
  });

  it("attachments over 3 is refused with 422 and creates nothing", async () => {
    const failRef = `MDL-${run}-SLOTFAIL`;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(failRef, { attachments: 4 }))));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "invalid", fields: ["attachments"] });
    expect(await ticketsOf(failRef)).toHaveLength(0);
    expect(logged).not.toHaveBeenCalled();
  });

  it("a slot creation failure never fails the case: 201, uploads: [] and a log line with codes only", async () => {
    const failRef = `MDL-${run}-SLOTRPC`;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const realRpc = db.rpc.bind(db);
    const rpc = vi.spyOn(db, "rpc").mockImplementation(((fn: string, args?: Record<string, unknown>) =>
      fn === "attachments_create_slots"
        ? Promise.resolve({ data: null, error: { code: "XX000", message: "boom" } })
        : realRpc(fn, args)) as typeof db.rpc);
    try {
      const failing = aCase(failRef, { attachments: 3 });
      const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(failing)));
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.uploads).toEqual([]);
      const [ticket] = await ticketsOf(failRef);
      expect(ticket.number).toBe(body.number);
      slotTicketIds.push(ticket.id as string);
      const lines = logged.mock.calls.map((args) => args.map(String).join(" "));
      expect(lines).toContain("intake: upload slots not created (reclutamiento) [attachments_create_slots:XX000]");
      for (const line of lines) {
        for (const value of [failing.name, failing.email, failing.message, failing.subject, failRef, "boom"]) {
          expect(line).not.toContain(value);
        }
      }
    } finally {
      rpc.mockRestore();
    }
  });
});

describe("POST /api/intake/v1/erase", () => {
  const eraseRef = `MDL-${run}-ERASE`;
  const keepRef = `MDL-${run}-KEEP`;

  it("deletes the sender's tickets with their rows, and a repeat deletes nothing else", async () => {
    for (const ref of [eraseRef, keepRef]) {
      const res = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(ref))));
      expect(res.status).toBe(201);
    }
    const [erased] = await ticketsOf(eraseRef);

    const erase = { request_id: randomUUID(), sender_kind: "candidate", sender_ref: eraseRef };
    eraseRequestIds.push(erase.request_id);
    const first = await postErase(signed("/api/intake/v1/erase", JSON.stringify(erase)));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ deleted: 1 });

    expect(await ticketsOf(eraseRef)).toHaveLength(0);
    for (const table of ["messages", "case_links", "ticket_events"]) {
      expect(await countWhere(table, "ticket_id", erased.id)).toBe(0);
    }
    expect(await ticketsOf(keepRef)).toHaveLength(1);

    // The audit keeps only the source, the time and the count.
    const { data: events } = await db
      .from("ticket_events")
      .select("id, actor, detail")
      .is("ticket_id", null)
      .eq("kind", "erase")
      .order("created_at", { ascending: false })
      .limit(1);
    eraseEventIds.push(...(events ?? []).map((event) => event.id as string));
    expect(events?.map(({ actor, detail }) => ({ actor, detail }))).toEqual([
      { actor: "reclutamiento", detail: { deleted: 1 } },
    ]);

    // A new case from the same sender after the erasure is not touched by a retry.
    const later = await postCase(signed("/api/intake/v1/cases", JSON.stringify(aCase(eraseRef))));
    expect(later.status).toBe(201);

    const again = await postErase(signed("/api/intake/v1/erase", JSON.stringify(erase)));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ deleted: 1 });
    expect(await ticketsOf(eraseRef)).toHaveLength(1);
    expect(await ticketsOf(keepRef)).toHaveLength(1);
  });

  it("a repeat of a case whose ticket was erased gets 410, creates nothing and sends no mail", async () => {
    const goneRef = `MDL-${run}-GONE`;
    const original = aCase(goneRef);
    const created = await postCase(signed("/api/intake/v1/cases", JSON.stringify(original)));
    expect(created.status).toBe(201);

    const erase = { request_id: randomUUID(), sender_kind: "candidate", sender_ref: goneRef };
    eraseRequestIds.push(erase.request_id);
    const erased = await postErase(signed("/api/intake/v1/erase", JSON.stringify(erase)));
    expect(await erased.json()).toEqual({ deleted: 1 });
    const { data: events } = await db
      .from("ticket_events")
      .select("id")
      .is("ticket_id", null)
      .eq("kind", "erase")
      .order("created_at", { ascending: false })
      .limit(1);
    eraseEventIds.push(...(events ?? []).map((event) => event.id as string));
    await runAfter();
    mail.mockClear();

    const retry = await postCase(signed("/api/intake/v1/cases", JSON.stringify(original)));
    expect(retry.status).toBe(410);
    await runAfter();
    expect(await retry.json()).toEqual({ error: "erased" });
    expect(await ticketsOf(goneRef)).toHaveLength(0);
    expect(mail).not.toHaveBeenCalled();
  });

  it("creates a visitor case and erases it by sender", async () => {
    const visitorRef = randomBytes(32).toString("hex");
    visitorRefs.push(visitorRef);
    const visitorCase = aCase(visitorRef, { sender_kind: "visitor", category: "sugerencia" });
    const created = await postCase(signed("/api/intake/v1/cases", JSON.stringify(visitorCase)));
    expect(created.status).toBe(201);
    await runAfter();
    expect(Object.keys(await created.json())).toEqual(["number", "uploads"]);

    const erase = { request_id: randomUUID(), sender_kind: "visitor", sender_ref: visitorRef };
    eraseRequestIds.push(erase.request_id);
    const erased = await postErase(signed("/api/intake/v1/erase", JSON.stringify(erase)));
    expect(erased.status).toBe(200);
    expect(await erased.json()).toEqual({ deleted: 1 });
    const { data: events } = await db
      .from("ticket_events")
      .select("id")
      .is("ticket_id", null)
      .eq("kind", "erase")
      .order("created_at", { ascending: false })
      .limit(1);
    eraseEventIds.push(...(events ?? []).map((event) => event.id as string));
    expect(await ticketsOf(visitorRef)).toHaveLength(0);
  });

  it("refuses an invalid erase request with 422", async () => {
    const res = await postErase(signed("/api/intake/v1/erase", JSON.stringify({ sender_kind: "candidate" })));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "invalid", fields: ["request_id", "sender_ref"] });
  });

  it("refuses an unsigned erase request with 401", async () => {
    const body = JSON.stringify({ request_id: randomUUID(), sender_kind: "candidate", sender_ref: keepRef });
    const res = await postErase(signed("/api/intake/v1/erase", body, "wrong-secret"));
    expect(res.status).toBe(401);
    expect(await ticketsOf(keepRef)).toHaveLength(1);
  });
});
