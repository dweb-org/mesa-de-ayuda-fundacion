// POST /api/case/attachments { number, token, count, turnstileToken }: upload
// slots for a sender's photos (addendum §5.2 steps 1-2), behind
// ATTACHMENTS_ENABLED. Order: the flag (404, before anything else), Turnstile
// (422 { error: "turnstile" }), count an integer 1-3 (422 { error: "invalid",
// fields: ["count"] }), the link (404, the same body as /api/case), the
// per-link limit (429), a closed case (409 { error: "closed" }), and the
// 20-per-ticket limit (409 { error: "limit" }). 200 { slots: [{ id, uploadUrl }] }.
// Contract: docs/design/api-contract.md §3.3.
import { requestUploadSlots } from "@/server/attachments";
import { internalError, json, notFound, rateLimited, readJsonObject } from "@/server/case-http";
import { attachmentsEnabled } from "@/server/env";
import { safeErrorCode } from "@/server/log-codes";
import { verifyTurnstile } from "@/server/turnstile";
import { ATTACHMENT_RULES } from "@/lib/attachment-rules";

export async function POST(request: Request): Promise<Response> {
  if (!attachmentsEnabled()) return notFound();
  const input = await readJsonObject(request);
  if (!(await verifyTurnstile(input?.turnstileToken))) return json(422, { error: "turnstile" });

  const count = input?.count;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > ATTACHMENT_RULES.perMessage) {
    return json(422, { error: "invalid", fields: ["count"] });
  }

  try {
    const result = await requestUploadSlots(input?.number, input?.token, count);
    if (result.result === "ok") return json(200, { slots: result.slots });
    if (result.result === "rate_limited") return rateLimited();
    if (result.result === "closed") return json(409, { error: "closed" });
    if (result.result === "limit") return json(409, { error: "limit" });
    return notFound();
  } catch (error) {
    console.error(`case: attachment slots failed [${safeErrorCode(error)}]`);
    return internalError();
  }
}
