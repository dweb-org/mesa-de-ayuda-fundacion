// POST /api/intake/v1/attachments/confirm { number, ids }: a site's signed
// confirm of the images it uploaded with a new case (the case route's
// `uploads`). Order: signature (401), per-source limit (429), the flag
// ATTACHMENTS_ENABLED (404 not_found), ids 1-3 distinct UUIDs (422 { error:
// "invalid", fields: ["ids"] }), the case's intake link for this source and
// number (404), the per-link confirm limit (429), the checks of the case
// page's confirm, then the ready images are attached to the case's first
// message. 200 { ready: [id], rejected: [id] }, in request order.
// Contract: docs/design/api-contract.md §2.4.
import { confirmIntakeUploads } from "@/server/attachments";
import { distinctUuids } from "@/server/case-http";
import { findIntakeLink } from "@/server/case-access";
import { attachmentsEnabled } from "@/server/env";
import { json, rateLimited, readSignedBody } from "@/server/intake-http";
import { safeErrorCode } from "@/server/log-codes";
import { hitRateLimit, INTAKE_LIMITS } from "@/server/tickets";
import { ATTACHMENT_RULES } from "@/lib/attachment-rules";
import { TICKET_NUMBER } from "@/lib/ticket-labels";

// Up to 3 images, each with a HEIC decode of at most 10 s, plus the transfers.
// The Node.js runtime is the default; `runtime` cannot be exported with cacheComponents.
export const maxDuration = 60;

const notFound = (): Response => json(404, { error: "not_found" });

export async function POST(request: Request): Promise<Response> {
  const signed = await readSignedBody(request);
  if (!signed.ok) return signed.response;
  const { source } = signed;

  try {
    const { perSource } = INTAKE_LIMITS;
    if (!(await hitRateLimit(`confirm:source:${source}`, perSource.limit, perSource.windowSeconds))) {
      return rateLimited();
    }
    if (!attachmentsEnabled()) return notFound();

    const body = typeof signed.body === "object" && signed.body !== null ? (signed.body as Record<string, unknown>) : {};
    const ids = distinctUuids(body.ids, 1, ATTACHMENT_RULES.perMessage);
    if (!ids) return json(422, { error: "invalid", fields: ["ids"] });

    // A number that is not SOP-NNNNNN cannot exist: 404 without a lookup.
    const number = typeof body.number === "string" && TICKET_NUMBER.test(body.number) ? body.number : null;
    const link = number === null ? null : await findIntakeLink(source, number);
    if (!link) return notFound();

    const result = await confirmIntakeUploads(link, ids);
    if (result.result === "rate_limited") return rateLimited();
    if (result.result !== "ok") return notFound();
    return json(200, { ready: result.ready, rejected: result.rejected });
  } catch (error) {
    console.error(`intake: confirm failed (${source}) [${safeErrorCode(error)}]`);
    return json(500, { error: "internal" });
  }
}
