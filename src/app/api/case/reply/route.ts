// POST /api/case/reply { number, token, body, turnstileToken, attachmentIds? }:
// a sender's reply. Order: Turnstile (422 { error: "turnstile" }) before
// anything else, then the body (422 { error: "invalid", fields: ["body"] }),
// then attachmentIds (422 { error: "invalid", fields: ["attachmentIds"] }),
// then the link (404, the same body as /api/case), the per-link limit (429),
// and the status rule (409 { error: "closed" }). 200 { ok: true } once stored.
//
// body: a string of at most 5000 characters. A body that is all whitespace is
// invalid unless attachmentIds is non-empty; it is then stored as ''. Any
// other body is stored verbatim. attachmentIds: optional, up to 3 distinct
// UUIDs of ready images of this case and link; a non-empty list is refused
// while ATTACHMENTS_ENABLED is off.
// Contract: docs/design/api-contract.md §3.2.
import { ATTACHMENT_RULES } from "@/lib/attachment-rules";
import { REPLY_MAX, requesterReply } from "@/server/case-access";
import { distinctUuids, internalError, json, notFound, rateLimited, readJsonObject } from "@/server/case-http";
import { attachmentsEnabled } from "@/server/env";
import { safeErrorCode } from "@/server/log-codes";
import { verifyTurnstile } from "@/server/turnstile";

const invalid = (field: "body" | "attachmentIds") => json(422, { error: "invalid", fields: [field] });

export async function POST(request: Request): Promise<Response> {
  const input = await readJsonObject(request);
  if (!(await verifyTurnstile(input?.turnstileToken))) return json(422, { error: "turnstile" });

  const ids = input?.attachmentIds === undefined ? [] : distinctUuids(input.attachmentIds, 0, ATTACHMENT_RULES.perMessage);
  const body = input?.body;
  if (typeof body !== "string" || body.length > REPLY_MAX) return invalid("body");
  const blank = body.trim().length === 0;
  if (blank && !ids?.length) return invalid("body");
  if (!ids || (ids.length > 0 && !attachmentsEnabled())) return invalid("attachmentIds");

  try {
    const result = await requesterReply(input?.number, input?.token, blank ? "" : body, ids);
    if (result === "ok") return json(200, { ok: true });
    if (result === "refused") return json(409, { error: "closed" });
    if (result === "rate_limited") return rateLimited();
    if (result === "invalid_attachments") return invalid("attachmentIds");
    if (result === "invalid_body") return invalid("body");
    return notFound();
  } catch (error) {
    console.error(`case: reply failed [${safeErrorCode(error)}]`);
    return internalError();
  }
}
