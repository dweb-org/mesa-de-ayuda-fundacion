// POST /api/intake/v1/cases: a signed case from one of the sites.
// 201 { number } when new, 200 { number } on a repeated request_id.
import { IntakeCase } from "@/server/intake-schema";
import { invalid, json, rateLimited, readSignedBody, senderRefOf, validate } from "@/server/intake-http";
import {
  createTicketFromIntake,
  hitRateLimit,
  INTAKE_LIMITS,
  RequestIdInUseError,
  senderLimitKey,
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
    console.error(`intake: case not created (${source})`);
    return json(500, { error: "internal" });
  }
}
