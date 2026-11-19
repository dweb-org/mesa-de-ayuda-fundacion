// POST /api/case/attachments/confirm { number, token, ids }: checks uploaded
// photos (addendum §5.2 step 3), behind ATTACHMENTS_ENABLED. Order: the flag
// (404, before anything else), ids 1-3 distinct UUIDs (422 { error: "invalid",
// fields: ["ids"] }), the link (404), the per-link limit (429).
// 200 { ready: [id], rejected: [id] }. No Turnstile: the slot request had one,
// and confirm only acts on this link's own pending uploads.
// Contract: docs/design/api-contract.md §3.4.
import { confirmUploads } from "@/server/attachments";
import { distinctUuids, internalError, json, notFound, rateLimited, readJsonObject } from "@/server/case-http";
import { attachmentsEnabled } from "@/server/env";
import { safeErrorCode } from "@/server/log-codes";
import { ATTACHMENT_RULES } from "@/lib/attachment-rules";

// Up to 3 images, each with a HEIC decode of at most 10 s, plus the transfers.
// The Node.js runtime is the default; `runtime` cannot be exported with cacheComponents.
export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  if (!attachmentsEnabled()) return notFound();
  const input = await readJsonObject(request);

  const ids = distinctUuids(input?.ids, 1, ATTACHMENT_RULES.perMessage);
  if (!ids) return json(422, { error: "invalid", fields: ["ids"] });

  try {
    const result = await confirmUploads(input?.number, input?.token, ids);
    if (result.result === "ok") return json(200, { ready: result.ready, rejected: result.rejected });
    if (result.result === "rate_limited") return rateLimited();
    return notFound();
  } catch (error) {
    console.error(`case: attachment confirm failed [${safeErrorCode(error)}]`);
    return internalError();
  }
}
