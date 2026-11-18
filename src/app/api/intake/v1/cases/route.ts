// POST /api/intake/v1/cases: a signed case from one of the sites.
// 201 { number } when new, 200 { number } on a repeated request_id,
// 410 { error: "erased" } when that request's ticket was erased since.
import { IntakeCase } from "@/server/intake-schema";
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
    if (seen !== null) return json(200, { number: seen.number });

    const senderRef = senderRefOf(signed.body);
    if (
      senderRef !== null &&
      !(await hitRateLimit(senderLimitKey(source, senderRef), perSender.limit, perSender.windowSeconds))
    ) {
      return rateLimited();
    }

    const input = validate(IntakeCase, signed);
    if (!input.ok) return input.response;

    const { number, created } = await createTicketFromIntake(source, input.data);
    return json(created ? 201 : 200, { number });
  } catch (error) {
    if (error instanceof RequestIdInUseError) return invalid(["request_id"]);
    if (error instanceof TicketErasedError) return erased();
    console.error(`intake: case not created (${source})`);
    return json(500, { error: "internal" });
  }
}
