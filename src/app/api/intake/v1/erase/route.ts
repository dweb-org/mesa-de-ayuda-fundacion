// POST /api/intake/v1/erase: a signed request to delete every ticket of one
// sender from the calling source. 200 { deleted }; a repeat returns the same count.
// The erased tickets' attachment files are deleted after the response, with
// after(); whatever fails stays queued for the daily cron (addendum §5.4).
// Contract: docs/design/api-contract.md.
import { after } from "next/server";
import { drainStorageDeletions } from "@/server/attachment-cleanup";
import { EraseRequest } from "@/server/intake-schema";
import { safeErrorCode } from "@/server/log-codes";
import { invalid, json, rateLimited, readSignedBody, validate } from "@/server/intake-http";
import { eraseSender, hitRateLimit, INTAKE_LIMITS, RequestIdInUseError } from "@/server/tickets";

export async function POST(request: Request): Promise<Response> {
  const signed = await readSignedBody(request);
  if (!signed.ok) return signed.response;
  const { source } = signed;

  try {
    const { perSource } = INTAKE_LIMITS;
    if (!(await hitRateLimit(`erase:source:${source}`, perSource.limit, perSource.windowSeconds))) {
      return rateLimited();
    }

    const input = validate(EraseRequest, signed);
    if (!input.ok) return input.response;

    const { deleted } = await eraseSender(source, input.data);
    if (deleted > 0) {
      after(() =>
        drainStorageDeletions().catch((error: unknown) => {
          console.error(`erase: storage cleanup deferred (${source}) [${safeErrorCode(error)}]`);
        }),
      );
    }
    return json(200, { deleted });
  } catch (error) {
    if (error instanceof RequestIdInUseError) return invalid(["request_id"]);
    console.error(`erase: request failed (${source}) [${safeErrorCode(error)}]`);
    return json(500, { error: "internal" });
  }
}
