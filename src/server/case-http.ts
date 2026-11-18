import "server-only";
// Shared steps of the case routes (public endpoints, SEC-NEXT-001: the caller
// is authorized by the case token in the body, checked in case-access.ts).
// No response echoes a submitted value, and every invalid link gets the same
// 404 body.
import { json } from "./intake-http";

export { json };

/** Largest body read: a 5000-character reply, escaped, plus the tokens. */
const MAX_BODY_BYTES = 64 * 1024;

export const notFound = (): Response => json(404, { error: "not_found" });
export const rateLimited = (): Response => json(429, { error: "rate_limited" });
export const internalError = (): Response => json(500, { error: "internal" });

/** The parsed JSON object of the body, or null when it is too large, not JSON or not an object. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return null;
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
