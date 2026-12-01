import "server-only";
// A safe code for a route's 500 log line (rule 7). Only allow-listed parts are
// kept: the operation and the database code a server module put in its
// message (`<operation> failed: <code>`), the field paths of a ZodError (never
// its input), or a PostgREST/Postgres error code. Anything else is
// "unexpected", and no message, value, token or personal data is ever logged.
import { z } from "zod";

/** Operations whose failures src/server reports as `<operation> failed: <code>`. */
const OPERATIONS = new Set([
  "hit_rate_limit",
  "refund_rate_limit",
  "intake_requests lookup",
  "tickets lookup",
  "create_ticket_from_intake",
  "erase_sender_from_intake",
  "case link lookup",
  "case messages lookup",
  "requester_reply",
  "attachments_create_slots",
  "attachment_set_result",
  "attachment storage",
  "attachment lookup",
  "attach_to_first_message",
  "storage_deletions lookup",
  "storage_deletions insert",
  "storage_deletions delete",
  "storage_deletions_failed",
  "attachments_expire",
  "attachments_queue_stale_incoming",
  "rate_limits lookup",
  "staff lookup",
]);

/** A Postgres SQLSTATE (five characters) or a PostgREST code (PGRST + digits). */
const DB_CODE = /^(?:[0-9A-Z]{5}|PGRST\d{3})$/;

/** Field names that may appear in a ZodError path: environment variable names and schema fields. */
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const FIELDS = new Set([
  "request_id",
  "sender_kind",
  "sender_ref",
  "name",
  "email",
  "category",
  "subject",
  "message",
  "context",
  "number",
  "status",
  "body",
  "count",
  "ids",
  "attachmentIds",
]);

function zodPaths(error: z.core.$ZodError): string {
  const paths = error.issues
    .map((issue) => issue.path.map(String))
    .filter((path) => path.length > 0 && path.every((part) => ENV_NAME.test(part) || FIELDS.has(part)))
    .map((path) => path.join("."));
  const unique = [...new Set(paths)];
  return unique.length > 0 ? `invalid:${unique.join(",")}` : "invalid";
}

export function safeErrorCode(error: unknown): string {
  if (error instanceof z.core.$ZodError) return zodPaths(error);
  if (error instanceof Error) {
    const match = /^(.+) failed: (\S*)$/.exec(error.message);
    if (match && OPERATIONS.has(match[1])) {
      return `${match[1].replace(/ /g, "_")}:${DB_CODE.test(match[2]) ? match[2] : "unknown"}`;
    }
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string" && DB_CODE.test(code)) return `db:${code}`;
  }
  return "unexpected";
}
