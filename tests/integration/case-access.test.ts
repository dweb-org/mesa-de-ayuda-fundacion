// The sender's case page routes against the local Supabase stack
// (npm run test:integration). Mail is stubbed; the Turnstile siteverify call is
// answered by a fetch stub, never the network. Every other fetch (Supabase)
// passes through.
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/mail", () => ({ sendMail: vi.fn(async () => {}) }));

import { POST as postCase } from "@/app/api/case/route";
import { POST as postReply } from "@/app/api/case/reply/route";
import { getCase, requesterReply } from "@/server/case-access";
import { sendMail } from "@/server/mail";
import { getSupabaseAdmin } from "@/server/supabase-admin";
import { hashToken } from "@/server/tokens";
import { SITEVERIFY_URL } from "@/server/turnstile";

const mail = vi.mocked(sendMail);
const db = getSupabaseAdmin();
const run = randomUUID().slice(0, 8);
const CONTACT_NAME = "Ana María Prueba";
const CONTACT_EMAIL = `ana.${run}@example.org`;
const TURNSTILE_SECRET = "test-turnstile-secret";
const GOOD_CAPTCHA = "captcha-ok";

// Turnstile stub: GOOD_CAPTCHA passes, anything else fails. Records what was
// sent. (The timeout is covered in tests/unit/turnstile.test.ts.)
const realFetch = globalThis.fetch;
const siteverifyCalls: URLSearchParams[] = [];
const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith("https://challenges.cloudflare.com/")) return realFetch(input, init);
  expect(url).toBe(SITEVERIFY_URL);
  const params = new URLSearchParams(init?.body as URLSearchParams | string);
  siteverifyCalls.push(params);
  const success = params.get("secret") === TURNSTILE_SECRET && params.get("response") === GOOD_CAPTCHA;
  return Response.json({ success, "error-codes": success ? [] : ["invalid-input-response"] });
});

let seq = 0;
/** A ticket with a requester message, a staff reply, an internal note and one active link. */
async function aTicket(overrides: Record<string, unknown> = {}) {
  seq += 1;
  const { data: ticket, error } = await db
    .from("tickets")
    .insert({
      source: "voluntariado",
      sender_kind: "volunteer",
      sender_ref: `VOL-${run}-${seq}`,
      contact_name: CONTACT_NAME,
      contact_email: CONTACT_EMAIL,
      category: "otro",
      subject: `Asunto ${run}`,
      status: "waiting_on_requester",
      ...overrides,
    })
    .select("id, number")
    .single();
  if (error) throw error;
  const token = randomBytes(32).toString("base64url");
  const at = (s: number) => new Date(Date.now() - 3_600_000 + s * 1000).toISOString();
  const { error: msgError } = await db.from("messages").insert([
    { ticket_id: ticket.id, author: "requester", body: "Mensaje inicial", internal: false, created_at: at(1) },
    { ticket_id: ticket.id, author: "staff", body: "Respuesta del equipo", internal: false, created_at: at(2) },
    { ticket_id: ticket.id, author: "staff", body: `Nota secreta ${run}`, internal: true, created_at: at(3) },
  ]);
  if (msgError) throw msgError;
  const { data: link, error: linkError } = await db
    .from("case_links")
    .insert({ ticket_id: ticket.id, token_hash: hashToken(token) })
    .select("id")
    .single();
  if (linkError) throw linkError;
  return { id: ticket.id as string, number: ticket.number as string, token, linkId: link.id as string };
}

async function ticketRow(id: string) {
  const { data, error } = await db
    .from("tickets")
    .select("status, resolved_at, closed_at, last_activity_at")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data;
}

async function requesterBodies(ticketId: string): Promise<string[]> {
  const { data, error } = await db
    .from("messages")
    .select("body")
    .eq("ticket_id", ticketId)
    .eq("author", "requester")
    .order("created_at");
  if (error) throw error;
  return data.map((m) => m.body as string);
}

const post = (path: string, body: unknown) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const read = (number: unknown, token: unknown) => postCase(post("/api/case", { number, token }));
const reply = (number: unknown, token: unknown, body: unknown, turnstileToken: unknown = GOOD_CAPTCHA) =>
  postReply(post("/api/case/reply", { number, token, body, turnstileToken }));

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchStub);
  vi.stubEnv("TURNSTILE_SECRET", TURNSTILE_SECRET);
  const { error } = await db.from("rate_limits").delete().like("key", "case:%");
  if (error) throw error;
});

afterAll(async () => {
  // Leave the local database as found (the pgTAP tests count rows).
  const { error } = await db.from("tickets").delete().like("sender_ref", `VOL-${run}-%`);
  if (error) throw error;
  const { error: rlError } = await db.from("rate_limits").delete().like("key", "case:%");
  if (rlError) throw rlError;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  mail.mockReset();
  mail.mockResolvedValue(undefined);
  siteverifyCalls.length = 0;
});

describe("reading a case", () => {
  it("the right token reads the case: first name, subject, status, non-internal messages only", async () => {
    const t = await aTicket();
    const view = await getCase(t.number, t.token);
    expect(view).toEqual({
      subject: `Asunto ${run}`,
      status: "waiting_on_requester",
      firstName: "Ana",
      // The integration config turns ATTACHMENTS_ENABLED on; HEIC_ENABLED is unset.
      attachmentsEnabled: true,
      heicEnabled: false,
      messages: [
        { author: "requester", body: "Mensaje inicial", created_at: expect.any(String), attachments: [] },
        { author: "staff", body: "Respuesta del equipo", created_at: expect.any(String), attachments: [] },
      ],
    });

    const res = await read(t.number, t.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(view)));
    // Never the email, the full name or an internal note.
    expect(text).not.toContain(CONTACT_EMAIL);
    expect(text).not.toContain(CONTACT_NAME);
    expect(text).not.toContain("Prueba");
    expect(text).not.toContain("Nota secreta");
  });

  // Review Focus 2.
  it("a revoked token, another ticket's token and malformed input get exactly the unknown number's 404", async () => {
    const a = await aTicket();
    const b = await aTicket();
    const revoked = await aTicket();
    const { error } = await db
      .from("case_links")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", revoked.linkId);
    if (error) throw error;

    const unknown = await read("SOP-999999", a.token);
    expect(unknown.status).toBe(404);
    const expected = await unknown.text();
    expect(JSON.parse(expected)).toEqual({ error: "not_found" });

    const cases: [string, Promise<Response>][] = [
      ["revoked token", read(revoked.number, revoked.token)],
      ["another ticket's token", read(a.number, b.token)],
      ["token x", read(a.number, "x")],
      ["empty token", read(a.number, "")],
      ["token not a string", read(a.number, 42)],
      ["number not a string", read({ n: a.number }, a.token)],
      ["no body fields", postCase(post("/api/case", {}))],
      ["not JSON", postCase(post("/api/case", "k=" + a.token))],
    ];
    for (const [label, pending] of cases) {
      const res = await pending;
      expect(res.status, label).toBe(404);
      expect(await res.text(), label).toBe(expected);
      expect(res.headers.get("Content-Type"), label).toBe(unknown.headers.get("Content-Type"));
      expect(res.headers.get("Cache-Control"), label).toBe("no-store");
    }
    expect(await getCase(revoked.number, revoked.token)).toBeNull();
    expect(await getCase(a.number, b.token)).toBeNull();
    expect(await getCase(a.number, "x")).toBeNull();

    // The reply route answers the same way, and stores nothing.
    for (const [number, token] of [
      ["SOP-999999", a.token],
      [revoked.number, revoked.token],
      [a.number, b.token],
      [a.number, "x"],
    ]) {
      const res = await reply(number, token, "Hola");
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(expected);
    }
    expect(await requesterBodies(a.id)).toEqual(["Mensaje inicial"]);
    expect(await requesterBodies(revoked.id)).toEqual(["Mensaje inicial"]);
    expect(mail).not.toHaveBeenCalled();
  });

  it("the 61st read of a link in an hour gets 429", async () => {
    const t = await aTicket();
    for (let i = 0; i < 60; i += 1) {
      expect((await read(t.number, t.token)).status).toBe(200);
    }
    const res = await read(t.number, t.token);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited" });
  });

  it("the rate-limit keys hold the link id, never the raw token", async () => {
    const t = await aTicket();
    await read(t.number, t.token);
    await reply(t.number, t.token, "Hola");
    const { data, error } = await db.from("rate_limits").select("key").like("key", `case:%${t.linkId}`);
    if (error) throw error;
    expect(data.map((r) => r.key).sort()).toEqual([`case:read:${t.linkId}`, `case:reply:${t.linkId}`]);
    const { count } = await db
      .from("rate_limits")
      .select("*", { count: "exact", head: true })
      .like("key", `%${t.token}%`);
    expect(count).toBe(0);
  });
});

describe("replying", () => {
  // Review Focus 3.
  it("a reply on resolved reopens the case as waiting_on_staff", async () => {
    const t = await aTicket({ status: "resolved", resolved_at: new Date(Date.now() - 86_400_000).toISOString() });
    const before = await ticketRow(t.id);
    expect(await requesterReply(t.number, t.token, "Sigue sin funcionar")).toBe("ok");
    const after = await ticketRow(t.id);
    expect(after.status).toBe("waiting_on_staff");
    expect(after.resolved_at).toBeNull();
    expect(new Date(after.last_activity_at).getTime()).toBeGreaterThan(new Date(before.last_activity_at).getTime());
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial", "Sigue sin funcionar"]);

    // The audit trail records the reply and the reopening, with no personal data or text.
    const { data: events, error } = await db
      .from("ticket_events")
      .select("actor, kind, detail")
      .eq("ticket_id", t.id)
      .order("created_at");
    if (error) throw error;
    expect(events).toEqual(
      expect.arrayContaining([
        { actor: "requester", kind: "status_changed", detail: { from: "resolved", to: "waiting_on_staff" } },
        { actor: "requester", kind: "requester_reply", detail: {} },
      ]),
    );
    const trail = JSON.stringify(events);
    for (const secret of [CONTACT_EMAIL, CONTACT_NAME, "Sigue sin funcionar", t.token, hashToken(t.token)]) {
      expect(trail).not.toContain(secret);
    }

    // Over HTTP too: 200 and the case keeps waiting on staff.
    const res = await reply(t.number, t.token, "Otro dato");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await ticketRow(t.id)).status).toBe("waiting_on_staff");
  });

  it("a reply on closed is refused (409) and stores nothing", async () => {
    const t = await aTicket({ status: "closed", closed_at: new Date().toISOString() });
    expect(await requesterReply(t.number, t.token, "Hola")).toBe("refused");
    const res = await reply(t.number, t.token, "Hola");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "closed" });
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial"]);
    expect((await ticketRow(t.id)).status).toBe("closed");
    expect(mail).not.toHaveBeenCalled();
  });

  // Review Focus 4.
  it("markup is stored and returned verbatim", async () => {
    const t = await aTicket();
    const markup = "<img src=x onerror=alert(1)>";
    const res = await reply(t.number, t.token, markup);
    expect(res.status).toBe(200);
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial", markup]);
    const view = await getCase(t.number, t.token);
    expect(view?.messages.at(-1)).toEqual({
      author: "requester",
      body: markup,
      created_at: expect.any(String),
      attachments: [],
    });
  });

  it("emoji and exactly 5000 characters are accepted; empty, whitespace-only and 5001 get 422 and store nothing", async () => {
    const t = await aTicket();
    const long = "a".repeat(4998) + "👋";
    expect(long.length).toBe(5000);
    expect((await reply(t.number, t.token, long)).status).toBe(200);
    for (const body of ["", " ", " \n\t ", "a".repeat(5001), 7, null]) {
      const res = await reply(t.number, t.token, body);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "invalid", fields: ["body"] });
    }
    expect((await reply(t.number, t.token, "  Hola  ")).status).toBe(200);
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial", long, "  Hola  "]);
  });

  it("the 11th reply of a link in an hour gets 429", async () => {
    const t = await aTicket();
    for (let i = 1; i <= 10; i += 1) {
      expect((await reply(t.number, t.token, `Respuesta ${i}`)).status).toBe(200);
    }
    const res = await reply(t.number, t.token, "Respuesta 11");
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited" });
    expect(await requesterBodies(t.id)).toHaveLength(11);
    expect(await requesterReply(t.number, t.token, "Otra")).toBe("rate_limited");
  });

  it("every reply notifies the owner with the number and source only, never the text", async () => {
    const t = await aTicket();
    expect(await requesterReply(t.number, t.token, `Texto privado ${run}`)).toBe("ok");
    expect((await reply(t.number, t.token, `Más texto ${run}`)).status).toBe(200);
    expect(mail).toHaveBeenCalledTimes(2);
    for (const [to, subject, text] of mail.mock.calls) {
      expect(to).toBe(process.env.OWNER_NOTIFY_EMAIL);
      expect(subject).toBe(`Nueva respuesta en ${t.number} (Voluntariado)`);
      const all = `${subject}\n${text}`;
      for (const secret of [run, CONTACT_EMAIL, CONTACT_NAME, "Ana", t.token]) expect(all).not.toContain(secret);
    }
  });

  it("a failed owner notice does not undo the reply", async () => {
    const t = await aTicket();
    mail.mockRejectedValue(new Error("SMTP down"));
    expect(await requesterReply(t.number, t.token, "Hola")).toBe("ok");
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial", "Hola"]);
  });
});

describe("Turnstile on the reply route", () => {
  it("is verified first with TURNSTILE_SECRET; a failed check refuses the reply before any lookup", async () => {
    const t = await aTicket();
    const res = await reply(t.number, t.token, "Hola", "captcha-bad");
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "turnstile" });
    expect(siteverifyCalls).toHaveLength(1);
    expect(siteverifyCalls[0].get("secret")).toBe(TURNSTILE_SECRET);
    expect(siteverifyCalls[0].get("response")).toBe("captcha-bad");
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial"]);
    // Nothing was counted against the link.
    const { count } = await db
      .from("rate_limits")
      .select("*", { count: "exact", head: true })
      .eq("key", `case:reply:${t.linkId}`);
    expect(count).toBe(0);
  });

  it("refuses when the token is missing, without calling Cloudflare", async () => {
    const t = await aTicket();
    const missing = postReply(post("/api/case/reply", { number: t.number, token: t.token, body: "Hola" }));
    expect((await missing).status).toBe(422);
    for (const captcha of [null, "", 5]) {
      const res = await reply(t.number, t.token, "Hola", captcha);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: "turnstile" });
    }
    const notJson = await postReply(post("/api/case/reply", "hola"));
    expect(notJson.status).toBe(422);
    expect(await notJson.json()).toEqual({ error: "turnstile" });
    expect(siteverifyCalls).toHaveLength(0);
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial"]);
  });

  it("refuses when TURNSTILE_SECRET is not set", async () => {
    const t = await aTicket();
    vi.stubEnv("TURNSTILE_SECRET", "");
    try {
      const res = await reply(t.number, t.token, "Hola");
      expect(res.status).toBe(422);
    } finally {
      vi.stubEnv("TURNSTILE_SECRET", TURNSTILE_SECRET);
    }
    expect(siteverifyCalls).toHaveLength(0);
    expect(await requesterBodies(t.id)).toEqual(["Mensaje inicial"]);
  });
});
