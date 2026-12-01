// POST /api/intake/v1/cases: a signed case from one of the sites.
// 201 { number, uploads } when new, 200 { number, uploads: [] } on a repeated
// request_id, 410 { error: "erased" } when that request's ticket was erased since.
// uploads holds one slot per requested image (attachments, 0–3) while
// ATTACHMENTS_ENABLED is on; a slot failure never fails or undoes the case.
// The response returns once the ticket is committed; the sender's and the
// owner's emails go out afterwards with after().
// Contract: docs/design/api-contract.md.
import { after } from "next/server";
import { createSlotsForLink } from "@/server/attachments";
import { findIntakeLink } from "@/server/case-access";
import { attachmentsEnabled } from "@/server/env";
import { IntakeCase } from "@/server/intake-schema";
import { safeErrorCode } from "@/server/log-codes";
import {
  erased,
  invalid,
  json,
  rateLimited,
  readSignedBody,
  requestIdOf,
  senderRefOf,
  validate,
} from "@/server/intake-http";
import {
  createTicketFromIntake,
  findCaseRequest,
  hitRateLimit,
  INTAKE_LIMITS,
  RequestIdInUseError,
  senderLimitKey,
  TicketErasedError,
} from "@/server/tickets";
import type { Source } from "@/server/signing";

export async function POST(request: Request): Promise<Response> {
  const signed = await readSignedBody(request);
  if (!signed.ok) return signed.response;
  const { source } = signed;

  try {
    const { perSource, perSender } = INTAKE_LIMITS;
    if (!(await hitRateLimit(`intake:source:${source}`, perSource.limit, perSource.windowSeconds))) {
      return rateLimited();
    }
    // A site's retry gets its answer even when the sender is at the per-sender limit.
    const requestId = requestIdOf(signed.body);
    const seen = requestId === null ? null : await findCaseRequest(source, requestId);
    if (seen === "erased") return erased();
    if (seen !== null) return json(200, { number: seen.number, uploads: [] });

    const senderRef = senderRefOf(signed.body);
    if (
      senderRef !== null &&
      !(await hitRateLimit(senderLimitKey(source, senderRef), perSender.limit, perSender.windowSeconds))
    ) {
      return rateLimited();
    }

    const input = validate(IntakeCase, signed);
    if (!input.ok) return input.response;

    const { number, created, sendEmails } = await createTicketFromIntake(source, input.data);
    if (sendEmails) after(sendEmails);
    const count = input.data.attachments ?? 0;
    const uploads = created && count > 0 && attachmentsEnabled() ? await uploadSlots(source, number, count) : [];
    return json(created ? 201 : 200, { number, uploads });
  } catch (error) {
    if (error instanceof RequestIdInUseError) return invalid(["request_id"]);
    if (error instanceof TicketErasedError) return erased();
    console.error(`intake: case not created (${source}) [${safeErrorCode(error)}]`);
    return json(500, { error: "internal" });
  }
}

type Upload = { id: string; uploadUrl: string };

/** The new case's upload slots, or [] (logged with a code only) when they cannot be made. */
async function uploadSlots(source: Source, number: string, count: number): Promise<Upload[]> {
  try {
    const link = await findIntakeLink(source, number);
    if (!link) {
      console.error(`intake: upload slots not created (${source}) [not_found]`);
      return [];
    }
    const slots = await createSlotsForLink(link, count);
    if (slots.result !== "ok") {
      console.error(`intake: upload slots not created (${source}) [${slots.result}]`);
      return [];
    }
    return slots.slots;
  } catch (error) {
    console.error(`intake: upload slots not created (${source}) [${safeErrorCode(error)}]`);
    return [];
  }
}
