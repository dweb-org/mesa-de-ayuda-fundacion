// POST /api/case { number, token }: the sender's case.
// 200 { subject, status, firstName, attachmentsEnabled, heicEnabled,
//       messages: [{ author, body, created_at, attachments: [{ id, url, width, height }] }] }
//     for an active link (attachments are [] while ATTACHMENTS_ENABLED is off);
// 404 { error: "not_found" } for every invalid one, whatever the reason;
// 429 { error: "rate_limited" } past 60 reads of the link in an hour.
// The token arrives in the body (from the page's URL fragment), never a URL.
// Contract: docs/design/api-contract.md.
import { CaseRateLimitedError, getCase } from "@/server/case-access";
import { internalError, json, notFound, rateLimited, readJsonObject } from "@/server/case-http";
import { safeErrorCode } from "@/server/log-codes";

export async function POST(request: Request): Promise<Response> {
  const input = await readJsonObject(request);
  try {
    // Malformed input is looked up like any other miss (same path, same 404).
    const view = await getCase(input?.number, input?.token);
    return view ? json(200, view) : notFound();
  } catch (error) {
    if (error instanceof CaseRateLimitedError) return rateLimited();
    console.error(`case: read failed [${safeErrorCode(error)}]`);
    return internalError();
  }
}
