import "server-only";
// Request signing for the intake API: X-Signature is the lowercase hex
// HMAC-SHA256 of `timestamp + "." + rawBody` under the source's secret.
import { createHmac, timingSafeEqual } from "node:crypto";
import { signingSecret } from "./env";

export const SOURCES = ["reclutamiento", "voluntariado"] as const;
export type Source = (typeof SOURCES)[number];

const MAX_SKEW_SECONDS = 300;

export type VerifyResult =
  | { ok: true; source: Source }
  | { ok: false; status: 401; code: "unknown_source" | "bad_signature" | "stale" };

export function signBody(secret: string, timestamp: string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

function isSource(value: string | null): value is Source {
  return value !== null && (SOURCES as readonly string[]).includes(value);
}

export function verifySignedRequest(headers: Headers, rawBody: string, nowSeconds: number): VerifyResult {
  const source = headers.get("x-source");
  const secret = isSource(source) ? signingSecret(source) : null;
  if (!isSource(source) || secret === null) return { ok: false, status: 401, code: "unknown_source" };

  const timestamp = headers.get("x-timestamp") ?? "";
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) {
    return { ok: false, status: 401, code: "stale" };
  }

  const given = headers.get("x-signature") ?? "";
  if (!/^[0-9a-f]{64}$/.test(given)) return { ok: false, status: 401, code: "bad_signature" };
  const expected = Buffer.from(signBody(secret, timestamp, rawBody), "hex");
  if (!timingSafeEqual(expected, Buffer.from(given, "hex"))) {
    return { ok: false, status: 401, code: "bad_signature" };
  }
  return { ok: true, source };
}
