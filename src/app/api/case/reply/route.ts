// POST /api/case/reply { number, token, body, turnstileToken }: a sender's reply.
// Order: Turnstile (422 { error: "turnstile" }) before anything else, then the
// body (422 { error: "invalid", fields: ["body"] }), then the link (404, the
// same body as /api/case), the per-link limit (429), and the status rule
// (409 { error: "closed" }). 200 { ok: true } once stored.
import { REPLY_MAX, requesterReply } from "@/server/case-access";
import { internalError, json, notFound, rateLimited, readJsonObject } from "@/server/case-http";
import { verifyTurnstile } from "@/server/turnstile";

export async function POST(request: Request): Promise<Response> {
  const input = await readJsonObject(request);
  if (!(await verifyTurnstile(input?.turnstileToken))) return json(422, { error: "turnstile" });

  const body = input?.body;
  if (typeof body !== "string" || body.length < 1 || body.length > REPLY_MAX) {
    return json(422, { error: "invalid", fields: ["body"] });
  }

  try {
    const result = await requesterReply(input?.number, input?.token, body);
    if (result === "ok") return json(200, { ok: true });
    if (result === "refused") return json(409, { error: "closed" });
    if (result === "rate_limited") return rateLimited();
    return notFound();
  } catch {
    console.error("case: reply failed");
    return internalError();
  }
}
