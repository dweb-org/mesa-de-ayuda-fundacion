// The case, intake, cron and attachment routes' 500 paths log a safe, allow-listed code (the DB error code
// a server module put in its message, the field paths of a ZodError, or a
// PostgREST code), never a submitted value, a token or personal data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const forced = vi.hoisted(() => ({ error: undefined as unknown }));
const fail = () => {
  throw forced.error;
};

vi.mock("@/server/tickets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/tickets")>()),
  hitRateLimit: vi.fn(async () => true),
  findCaseRequest: vi.fn(async () => null),
  createTicketFromIntake: vi.fn(async () => fail()),
  eraseSender: vi.fn(async () => fail()),
}));
vi.mock("@/server/case-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/case-access")>()),
  getCase: vi.fn(async () => fail()),
  requesterReply: vi.fn(async () => fail()),
}));
vi.mock("@/server/attachments", () => ({
  requestUploadSlots: vi.fn(async () => fail()),
  confirmUploads: vi.fn(async () => fail()),
}));
vi.mock("@/server/turnstile", () => ({ verifyTurnstile: vi.fn(async () => true) }));
vi.mock("@/server/housekeeping", () => ({ runHousekeeping: vi.fn(async () => fail()) }));
vi.mock("next/server", () => ({ after: vi.fn() }));

import { POST as postConfirm } from "@/app/api/case/attachments/confirm/route";
import { POST as postSlots } from "@/app/api/case/attachments/route";
import { POST as postReply } from "@/app/api/case/reply/route";
import { POST as postCase } from "@/app/api/case/route";
import { GET as getCron } from "@/app/api/cron/daily/route";
import { POST as postIntake } from "@/app/api/intake/v1/cases/route";
import { POST as postErase } from "@/app/api/intake/v1/erase/route";
import { safeErrorCode } from "@/server/log-codes";
import { signBody } from "@/server/signing";

const SECRET = "test-secret-reclutamiento";
const PERSONAL = {
  name: "Ana Secreta Prueba",
  email: "ana.secreta@example.org",
  subject: "Asunto privado",
  message: "Mensaje privado con datos",
  sender_ref: "MDL-SECRETO1",
};
const TOKEN = "tok_" + "s".repeat(39);

function signed(path: string, body: unknown): Request {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Source": "reclutamiento",
      "X-Timestamp": timestamp,
      "X-Signature": signBody(SECRET, timestamp, raw),
    },
    body: raw,
  });
}

const post = (path: string, body: unknown) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("SUPPORT_SECRET_RECLUTAMIENTO", SECRET);
  vi.stubEnv("CRON_SECRET", "cron-secret");
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  logged.mockRestore();
});

/** The single logged line, checked for the code and for every submitted value. */
async function expectLogged(res: Response, code: string, values: string[]) {
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "internal" });
  expect(logged).toHaveBeenCalledTimes(1);
  const line = logged.mock.calls[0].map(String).join(" ");
  expect(line).toContain(`[${code}]`);
  for (const value of values) expect(line).not.toContain(value);
}

describe("500 logs name a safe code and no submitted value", () => {
  it("intake: the DB code from create_ticket_from_intake", async () => {
    forced.error = new Error("create_ticket_from_intake failed: 23505");
    const body = {
      request_id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      sender_kind: "candidate",
      category: "otro",
      ...PERSONAL,
    };
    await expectLogged(await postIntake(signed("/api/intake/v1/cases", body)), "create_ticket_from_intake:23505", [
      ...Object.values(PERSONAL),
    ]);
  });

  it("erase: the field paths of a ZodError (a missing setting), never values", async () => {
    forced.error = z.object({ SUPABASE_SERVICE_ROLE_KEY: z.string() }).safeParse({ SUPABASE_SERVICE_ROLE_KEY: 7 }).error;
    const body = { request_id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5c", sender_kind: "candidate", sender_ref: PERSONAL.sender_ref };
    await expectLogged(await postErase(signed("/api/intake/v1/erase", body)), "invalid:SUPABASE_SERVICE_ROLE_KEY", [
      PERSONAL.sender_ref,
    ]);
  });

  it("case read: the lookup's code, never the token", async () => {
    forced.error = new Error("case link lookup failed: PGRST301");
    await expectLogged(await postCase(post("/api/case", { number: "SOP-000001", token: TOKEN })), "case_link_lookup:PGRST301", [
      TOKEN,
    ]);
  });

  it("case reply: the RPC's code, never the reply text or the token", async () => {
    forced.error = new Error("requester_reply failed: 40001");
    const body = { number: "SOP-000001", token: TOKEN, body: PERSONAL.message, turnstileToken: "ok" };
    await expectLogged(await postReply(post("/api/case/reply", body)), "requester_reply:40001", [TOKEN, PERSONAL.message]);
  });

  it("attachment slots: the RPC's code, never the token", async () => {
    vi.stubEnv("ATTACHMENTS_ENABLED", "true");
    forced.error = new Error("attachments_create_slots failed: 40001");
    const body = { number: "SOP-000001", token: TOKEN, count: 2, turnstileToken: "ok" };
    await expectLogged(await postSlots(post("/api/case/attachments", body)), "attachments_create_slots:40001", [TOKEN]);
  });

  it("attachment confirm: a Storage status as unknown, never an id or the token", async () => {
    vi.stubEnv("ATTACHMENTS_ENABLED", "true");
    const id = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5d";
    forced.error = new Error("attachment storage failed: 500");
    const body = { number: "SOP-000001", token: TOKEN, ids: [id] };
    await expectLogged(await postConfirm(post("/api/case/attachments/confirm", body)), "attachment_storage:unknown", [
      TOKEN,
      id,
    ]);
  });

  it("case reply with attachment ids: the RPC's code, never an id, the text or the token", async () => {
    vi.stubEnv("ATTACHMENTS_ENABLED", "true");
    const id = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5e";
    forced.error = new Error("requester_reply failed: 40001");
    const body = { number: "SOP-000001", token: TOKEN, body: PERSONAL.message, turnstileToken: "ok", attachmentIds: [id] };
    await expectLogged(await postReply(post("/api/case/reply", body)), "requester_reply:40001", [
      TOKEN,
      PERSONAL.message,
      id,
    ]);
  });

  it("cron: a PostgREST error's code, never its message or details", async () => {
    forced.error = Object.assign(new Error(`duplicate key ${PERSONAL.email}`), {
      code: "23505",
      details: `Key (contact_email)=(${PERSONAL.email}) already exists.`,
    });
    const req = new Request("http://localhost/api/cron/daily", { headers: { authorization: "Bearer cron-secret" } });
    await expectLogged(await getCron(req), "db:23505", [PERSONAL.email, "duplicate key"]);
  });

  it("an error outside the allow list is logged as 'unexpected', without its message", async () => {
    forced.error = new Error(`${PERSONAL.email} failed: ${PERSONAL.name}`);
    await expectLogged(await postCase(post("/api/case", { number: "SOP-000001", token: TOKEN })), "unexpected", [
      PERSONAL.email,
      PERSONAL.name,
    ]);
  });
});

describe("safeErrorCode", () => {
  it("keeps only allow-listed operations and well-formed codes", () => {
    expect(safeErrorCode(new Error("hit_rate_limit failed: 42501"))).toBe("hit_rate_limit:42501");
    expect(safeErrorCode(new Error("hit_rate_limit failed: ana@example.org"))).toBe("hit_rate_limit:unknown");
    expect(safeErrorCode(new Error("hit_rate_limit failed: undefined"))).toBe("hit_rate_limit:unknown");
    expect(safeErrorCode(new Error("refund_rate_limit failed: 42501"))).toBe("refund_rate_limit:42501");
    expect(safeErrorCode(new Error("something else failed: 42501"))).toBe("unexpected");
    expect(safeErrorCode({ code: "not a code" })).toBe("unexpected");
    expect(safeErrorCode("ana@example.org")).toBe("unexpected");
    expect(safeErrorCode(z.url().safeParse("x").error)).toBe("invalid");
    expect(safeErrorCode(new Error("attachments_create_slots failed: 40001"))).toBe("attachments_create_slots:40001");
    expect(safeErrorCode(new Error("attachment_set_result failed: 22023"))).toBe("attachment_set_result:22023");
    expect(safeErrorCode(new Error("attachment lookup failed: PGRST116"))).toBe("attachment_lookup:PGRST116");
    expect(safeErrorCode(new Error("attachment storage failed: 413"))).toBe("attachment_storage:unknown");
    const fields = z.object({ count: z.number(), ids: z.array(z.uuid()), attachmentIds: z.array(z.uuid()) }).safeParse({});
    expect(safeErrorCode(fields.error)).toBe("invalid:count,ids,attachmentIds");
  });

  it("drops ZodError paths that are not plain field names", () => {
    const error = z.record(z.string(), z.number()).safeParse({ "ana@example.org": "x" }).error;
    expect(safeErrorCode(error)).toBe("invalid");
  });
});
