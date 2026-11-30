import "server-only";
// Staff operations. Each takes the caller's own Supabase session client,
// checks it and its role with staffCaller() through that session (spec §5.2:
// a lector may read and add notes only), validates its input, and only then
// writes with the service role. The server actions in
// staff-actions.ts pass the request's session; tests pass a signed-in client.
// Logs name only the ticket number (rule 7).
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { STAFF_BODY_MAX, TICKET_NUMBER, TICKET_STATUSES } from "@/lib/ticket-labels";
import { drainStorageDeletions } from "./attachment-cleanup";
import { signedViewUrls } from "./attachment-storage";
import { appUrl, attachmentsEnabled, mailSendBudgetMs } from "./env";
import { sendMail } from "./mail";
import { withinBudget } from "./mail-budget";
import { caseCreatedEmail, staffReplyEmail } from "./mail-templates";
import { statusAfterStaffReply, type TicketStatus } from "./status";
import { getSupabaseAdmin } from "./supabase-admin";
import { newCaseToken } from "./tokens";

export type ActionError = "forbidden" | "invalid" | "not_found" | "failed";
export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: ActionError };

const Number_ = z.string().regex(TICKET_NUMBER);
const Status = z.enum(TICKET_STATUSES);
const ReplyInput = z.object({
  number: Number_,
  // Stored verbatim; only text that is all whitespace is refused.
  body: z
    .string()
    .min(1)
    .max(STAFF_BODY_MAX)
    .refine((s) => s.trim().length > 0),
  internal: z.boolean(),
  newStatus: Status.optional(),
});

export type StaffRole = "admin" | "lector";

/**
 * The caller's user id and role, or null when the session is missing or the
 * caller is not active staff at aal2 (staff_role() is null unless is_staff()).
 * Fails closed on any error.
 */
export async function staffCaller(session: SupabaseClient): Promise<{ userId: string; role: StaffRole } | null> {
  const { data, error } = await session.auth.getUser();
  if (error || !data.user) return null;
  const { data: role, error: rpcError } = await session.rpc("staff_role");
  if (rpcError || (role !== "admin" && role !== "lector")) return null;
  return { userId: data.user.id, role };
}

/** The admin's user id, or null for anyone else (a lector included). */
async function adminUserId(session: SupabaseClient): Promise<string | null> {
  const caller = await staffCaller(session);
  return caller?.role === "admin" ? caller.userId : null;
}

const forbidden = { ok: false, error: "forbidden" } as const;
const invalid = { ok: false, error: "invalid" } as const;
const notFound = { ok: false, error: "not_found" } as const;
const failed = { ok: false, error: "failed" } as const;

const caseLink = (number: string, token: string) => `${appUrl()}/c/${number}#k=${token}`;

/**
 * Builds and sends one email within the budget; true when it was sent. The
 * builder runs inside the try, so a bad APP_URL fails this send (the reply is
 * already stored) instead of failing the action and inviting a second reply.
 */
async function trySend(to: string, build: () => { subject: string; text: string; html: string }): Promise<boolean> {
  try {
    const mail = build();
    await withinBudget(mailSendBudgetMs(), () => sendMail(to, mail.subject, mail.text, mail.html));
    return true;
  } catch {
    return false;
  }
}

/**
 * Clears "correo no enviado" once the email with this link is sent, unless a
 * newer link was issued since (clear_notify_mark compares the links).
 */
async function clearNotifyFailed(number: string, tokenHash: string): Promise<void> {
  const { error } = await getSupabaseAdmin().rpc("clear_notify_mark", { p_number: number, p_token_hash: tokenHash });
  if (error) console.error(`staff: mail sent but flag not cleared for ${number}: ${error.code}`);
}

/**
 * A reply (internal false) or an internal note. A reply issues a new case link
 * for its email (only hashes are stored, so an old token cannot be resent);
 * earlier links stay valid (owner decision, 2026-11-18). The RPC sets
 * "correo no enviado" with the new link; only that link's sent email clears
 * it, so a failure, a timeout or a crash leaves it set.
 * A note sends nothing and leaves the links and the mark alone.
 */
export async function staffReply(
  session: SupabaseClient,
  number: string,
  body: string,
  internal: boolean,
  newStatus?: TicketStatus,
): Promise<ActionResult<{ mailed: boolean }>> {
  const caller = await staffCaller(session);
  if (!caller) return forbidden;
  // A lector may add an internal note that leaves the status alone, nothing else.
  if (caller.role !== "admin" && (internal !== true || newStatus !== undefined)) return forbidden;
  const userId = caller.userId;
  const input = ReplyInput.safeParse({ number, body, internal, newStatus });
  if (!input.success) return invalid;

  const link = input.data.internal ? null : newCaseToken();
  const status = input.data.internal
    ? (input.data.newStatus ?? null)
    : // The rule does not depend on the current status, so it is not read first.
      statusAfterStaffReply("waiting_on_staff", input.data.newStatus);
  const { data, error } = await getSupabaseAdmin().rpc("staff_reply", {
    p_number: input.data.number,
    p_staff_user_id: userId,
    p_body: input.data.body,
    p_internal: input.data.internal,
    p_status: status,
    p_token_hash: link?.hash ?? null,
  });
  if (error) {
    console.error(`staff: reply failed for ${input.data.number}: ${error.code}`);
    return failed;
  }
  if (data === null) return notFound;
  if (!link) return { ok: true, mailed: false };

  const { contact_email } = data as { contact_email: string };
  const mailed = await trySend(contact_email, () =>
    staffReplyEmail(input.data.number, caseLink(input.data.number, link.token)),
  );
  // The RPC set the mark with the new link; only its sent email clears it.
  if (mailed) await clearNotifyFailed(input.data.number, link.hash);
  else console.error(`staff: reply mail not sent for ${input.data.number}`);
  return { ok: true, mailed };
}

export async function setStatus(session: SupabaseClient, number: string, status: TicketStatus): Promise<ActionResult> {
  const userId = await adminUserId(session);
  if (!userId) return forbidden;
  const input = z.object({ number: Number_, status: Status }).safeParse({ number, status });
  if (!input.success) return invalid;
  const { data, error } = await getSupabaseAdmin().rpc("staff_set_status", {
    p_number: input.data.number,
    p_staff_user_id: userId,
    p_status: input.data.status,
  });
  if (error) {
    console.error(`staff: status change failed for ${input.data.number}: ${error.code}`);
    return failed;
  }
  return data === true ? { ok: true } : notFound;
}

/**
 * "Reenviar enlace": revokes every earlier link (the only action that does),
 * creates one and emails it. The RPC sets
 * notify_failed_at in the same transaction; it is cleared only after that
 * email is sent, so a failure, a timeout or a crash leaves it set.
 */
export async function reissueLink(session: SupabaseClient, number: string): Promise<ActionResult<{ mailed: boolean }>> {
  const userId = await adminUserId(session);
  if (!userId) return forbidden;
  const input = Number_.safeParse(number);
  if (!input.success) return invalid;
  const { token, hash } = newCaseToken();
  const { data, error } = await getSupabaseAdmin().rpc("staff_reissue_link", {
    p_number: input.data,
    p_staff_user_id: userId,
    p_token_hash: hash,
  });
  if (error) {
    console.error(`staff: reissue failed for ${input.data}: ${error.code}`);
    return failed;
  }
  if (data === null) return notFound;
  const { contact_email } = data as { contact_email: string };
  const mailed = await trySend(contact_email, () => caseCreatedEmail(input.data, caseLink(input.data, token)));
  if (mailed) await clearNotifyFailed(input.data, hash);
  else console.error(`staff: reissued link mail not sent for ${input.data}`);
  return { ok: true, mailed };
}

export async function deleteTicket(session: SupabaseClient, number: string): Promise<ActionResult> {
  const userId = await adminUserId(session);
  if (!userId) return forbidden;
  const input = Number_.safeParse(number);
  if (!input.success) return invalid;
  const { data, error } = await getSupabaseAdmin().rpc("staff_delete_ticket", {
    p_number: input.data,
    p_staff_user_id: userId,
  });
  if (error) {
    console.error(`staff: delete failed for ${input.data}: ${error.code}`);
    return failed;
  }
  if (data !== true) return notFound;
  // The delete queued the ticket's attachment files; delete them now. On a
  // failure they stay queued and the daily cron deletes them (addendum §5.4).
  try {
    await drainStorageDeletions();
  } catch {
    console.error(`staff: storage cleanup deferred for ${input.data}`);
  }
  return { ok: true };
}

/**
 * 60-second signed view URLs for the ticket's ready, attached images, by
 * attachment id, made for this request only (never cached; SEC-NEXT-006).
 * The rows are read through the caller's session (RLS: staff select policy);
 * only the signing uses the service role, because the bucket has no policies.
 * Both roles may call it. forbidden without staff; not_found while ATTACHMENTS_ENABLED is off and for
 * an unknown or malformed number. Read-only: no refresh.
 */
export async function attachmentUrls(
  session: SupabaseClient,
  number: string,
): Promise<ActionResult<{ urls: Record<string, string> }>> {
  if (!(await staffCaller(session))) return forbidden;
  if (!attachmentsEnabled()) return notFound;
  const input = Number_.safeParse(number);
  if (!input.success) return notFound;
  const { data: ticket, error } = await session.from("tickets").select("id").eq("number", input.data).maybeSingle();
  if (error) {
    console.error(`staff: attachment lookup failed for ${input.data}: ${error.code}`);
    return failed;
  }
  if (!ticket) return notFound;
  const { data: rows, error: rowsError } = await session
    .from("attachments")
    .select("id, storage_path")
    .eq("ticket_id", ticket.id)
    .eq("status", "ready")
    .not("message_id", "is", null);
  if (rowsError) {
    console.error(`staff: attachment lookup failed for ${input.data}: ${rowsError.code}`);
    return failed;
  }
  const list = (rows ?? []) as { id: string; storage_path: string }[];
  let signed: Map<string, string>;
  try {
    signed = await signedViewUrls(list.map((r) => r.storage_path));
  } catch {
    console.error(`staff: attachment URLs not signed for ${input.data}`);
    return failed;
  }
  const urls: Record<string, string> = {};
  for (const r of list) {
    const url = signed.get(r.storage_path);
    if (url) urls[r.id] = url;
  }
  return { ok: true, urls };
}
