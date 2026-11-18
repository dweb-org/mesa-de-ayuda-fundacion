import "server-only";
// Shared steps of the signed intake routes. Order: read the raw body, verify
// the signature, rate-limit (a case's repeat lookup sits between the per-source
// and per-sender limits), then validate. No response echoes a submitted value.
import { z } from "zod";
import { verifySignedRequest, type Source } from "./signing";

export function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export const rateLimited = (): Response => json(429, { error: "rate_limited" });

export const erased = (): Response => json(410, { error: "erased" });

export function invalid(fields: string[]): Response {
  return json(422, { error: "invalid", fields });
}

export type SignedBody =
  | { ok: true; source: Source; body: unknown; isJson: boolean }
  | { ok: false; response: Response };

/** Reads the raw body and verifies its signature before anything parses it. */
export async function readSignedBody(request: Request): Promise<SignedBody> {
  const raw = await request.text();
  const verified = verifySignedRequest(request.headers, raw, Math.floor(Date.now() / 1000));
  if (!verified.ok) return { ok: false, response: json(verified.status, { error: verified.code }) };
  try {
    return { ok: true, source: verified.source, body: JSON.parse(raw) as unknown, isJson: true };
  } catch {
    return { ok: true, source: verified.source, body: undefined, isJson: false };
  }
}

/** The sender_ref of a not-yet-validated body, when it has a usable one. */
export function senderRefOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const ref = (body as Record<string, unknown>).sender_ref;
  return typeof ref === "string" && ref.length >= 1 && ref.length <= 64 ? ref : null;
}

/** The request_id of a not-yet-validated body, when it is a UUID. */
export function requestIdOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const parsed = z.uuid().safeParse((body as Record<string, unknown>).request_id);
  return parsed.success ? parsed.data : null;
}

/** Validates a parsed body; on failure, the names of the bad fields (never their values). */
export function validate<T extends z.ZodType>(
  schema: T,
  signed: { body: unknown; isJson: boolean },
): { ok: true; data: z.infer<T> } | { ok: false; response: Response } {
  if (!signed.isJson) return { ok: false, response: invalid([]) };
  const result = schema.safeParse(signed.body);
  if (result.success) return { ok: true, data: result.data };
  const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".")).filter(Boolean))];
  return { ok: false, response: invalid(fields) };
}
