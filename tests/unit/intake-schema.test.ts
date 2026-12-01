import { describe, expect, it } from "vitest";
import { EraseRequest, IntakeCase } from "@/server/intake-schema";

const valid = {
  request_id: "0b8f3c1e-4a5d-4e2b-9c7a-1f2e3d4c5b6a",
  sender_kind: "candidate",
  sender_ref: "MDL-ABC123",
  name: "Ana Pérez",
  email: "ana@example.org",
  category: "postulacion",
  subject: "Consulta",
  message: "Hola",
};

function issuesOf(input: unknown): string[] {
  const result = IntakeCase.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe("IntakeCase", () => {
  it("accepts a valid case", () => {
    expect(IntakeCase.safeParse(valid).success).toBe(true);
    expect(IntakeCase.safeParse({ ...valid, context: "Vacante: Coordinación" }).success).toBe(true);
  });

  it("rejects a subject of 151 characters and accepts 150", () => {
    expect(issuesOf({ ...valid, subject: "a".repeat(151) })).toEqual(["subject"]);
    expect(issuesOf({ ...valid, subject: "a".repeat(150) })).toEqual([]);
  });

  it("rejects a message of 5001 characters and accepts 5000", () => {
    expect(issuesOf({ ...valid, message: "a".repeat(5001) })).toEqual(["message"]);
    expect(issuesOf({ ...valid, message: "a".repeat(5000) })).toEqual([]);
  });

  it("rejects an empty subject or message", () => {
    expect(issuesOf({ ...valid, subject: "", message: "" })).toEqual(["subject", "message"]);
  });

  it("rejects a bad email", () => {
    expect(issuesOf({ ...valid, email: "no-es-un-correo" })).toEqual(["email"]);
  });

  it("rejects an unknown category", () => {
    expect(issuesOf({ ...valid, category: "facturacion" })).toEqual(["category"]);
  });

  it("rejects the other bounds", () => {
    expect(issuesOf({ ...valid, name: "a".repeat(121) })).toEqual(["name"]);
    expect(issuesOf({ ...valid, sender_ref: "a".repeat(65) })).toEqual(["sender_ref"]);
    expect(issuesOf({ ...valid, context: "a".repeat(501) })).toEqual(["context"]);
    expect(issuesOf({ ...valid, request_id: "not-a-uuid" })).toEqual(["request_id"]);
    expect(issuesOf({ ...valid, sender_kind: "staff" })).toEqual(["sender_kind"]);
  });

  it("accepts a visitor with a 64-character lowercase hex sender_ref", () => {
    const sender_ref = "0123456789abcdef".repeat(4);
    expect(issuesOf({ ...valid, sender_kind: "visitor", sender_ref })).toEqual([]);
  });

  it("accepts the sitio, acceso and sugerencia categories", () => {
    for (const category of ["sitio", "acceso", "sugerencia"]) {
      expect(issuesOf({ ...valid, category })).toEqual([]);
    }
  });

  it("accepts markup and emoji unchanged", () => {
    const message = '<script>alert("x")</script> 👋🏽 ¡Gracias! <img src=x onerror=alert(1)>';
    const subject = "<b>Ayuda</b> 🙏";
    const parsed = IntakeCase.parse({ ...valid, subject, message });
    expect(parsed.message).toBe(message);
    expect(parsed.subject).toBe(subject);
  });
});

describe("EraseRequest", () => {
  it("accepts request_id, sender_kind and sender_ref", () => {
    const input = { request_id: valid.request_id, sender_kind: "volunteer", sender_ref: "1234" };
    expect(EraseRequest.parse(input)).toEqual(input);
  });

  it("rejects a missing sender_ref or bad request_id", () => {
    const result = EraseRequest.safeParse({ request_id: "x", sender_kind: "candidate" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["request_id", "sender_ref"]);
  });
});
