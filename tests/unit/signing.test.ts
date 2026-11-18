import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { signBody, verifySignedRequest } from "@/server/signing";

// Shared with the FUNDACION plan: the PHP helper must produce the same value.
const SECRET = "test-secret-reclutamiento";
const TIMESTAMP = "1763481600";
const BODY = '{"sender_kind":"candidate","sender_ref":"MDL-ABC123"}';
const SIGNATURE = "cd4b1ea11ae9b0a43371424e27d8f30ea3aa22d9db1c190aa8b676fddfb030c9";

function headers(source: string, signature = SIGNATURE, timestamp = TIMESTAMP): Headers {
  return new Headers({ "X-Source": source, "X-Timestamp": timestamp, "X-Signature": signature });
}

describe("signing", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.SUPPORT_SECRET_RECLUTAMIENTO = SECRET;
    process.env.SUPPORT_SECRET_VOLUNTARIADO = "test-secret-voluntariado";
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it("matches the shared test vector", () => {
    expect(signBody(SECRET, TIMESTAMP, BODY)).toBe(SIGNATURE);
  });

  it("accepts the test vector inside the allowed skew", () => {
    expect(verifySignedRequest(headers("reclutamiento"), BODY, Number(TIMESTAMP) + 300)).toEqual({
      ok: true,
      source: "reclutamiento",
    });
  });

  it("refuses a stale timestamp", () => {
    expect(verifySignedRequest(headers("reclutamiento"), BODY, Number(TIMESTAMP) + 301)).toEqual({
      ok: false,
      status: 401,
      code: "stale",
    });
  });

  it("refuses a timestamp from the future beyond the skew", () => {
    const result = verifySignedRequest(headers("reclutamiento"), BODY, Number(TIMESTAMP) - 301);
    expect(result).toMatchObject({ ok: false, code: "stale" });
  });

  it("refuses a one-character body change", () => {
    const tampered = BODY.replace("ABC123", "ABC124");
    expect(verifySignedRequest(headers("reclutamiento"), tampered, Number(TIMESTAMP))).toEqual({
      ok: false,
      status: 401,
      code: "bad_signature",
    });
  });

  it("refuses an unknown source", () => {
    expect(verifySignedRequest(headers("otro"), BODY, Number(TIMESTAMP))).toEqual({
      ok: false,
      status: 401,
      code: "unknown_source",
    });
  });

  it("refuses a valid signature presented under the other source", () => {
    const result = verifySignedRequest(headers("voluntariado"), BODY, Number(TIMESTAMP));
    expect(result).toMatchObject({ ok: false, code: "bad_signature" });
  });

  it("refuses a known source whose secret is not configured", () => {
    delete process.env.SUPPORT_SECRET_VOLUNTARIADO;
    const result = verifySignedRequest(headers("voluntariado"), BODY, Number(TIMESTAMP));
    expect(result).toMatchObject({ ok: false, code: "unknown_source" });
  });

  it("refuses a malformed or missing signature", () => {
    expect(verifySignedRequest(headers("reclutamiento", "zz"), BODY, Number(TIMESTAMP))).toMatchObject({
      code: "bad_signature",
    });
    const missing = new Headers({ "X-Source": "reclutamiento", "X-Timestamp": TIMESTAMP });
    expect(verifySignedRequest(missing, BODY, Number(TIMESTAMP))).toMatchObject({ code: "bad_signature" });
  });

  it("refuses a non-numeric timestamp as stale", () => {
    const result = verifySignedRequest(headers("reclutamiento", SIGNATURE, "abc"), BODY, Number(TIMESTAMP));
    expect(result).toMatchObject({ ok: false, code: "stale" });
  });
});
