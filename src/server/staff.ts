import "server-only";
// Staff operations. Each takes the caller's own Supabase session client,
// checks it with is_staff() through that session, validates its input, and
// only then writes with the service role. The server actions in
// staff-actions.ts pass the request's session; tests pass a signed-in client.
// Logs name only the ticket number (rule 7).
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { STAFF_BODY_MAX, TICKET_NUMBER, TICKET_STATUSES } from "@/lib/ticket-labels";
import { appUrl, mailSendBudgetMs } from "./env";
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
  body: z.string().min(1).max(STAFF_BODY_MAX),
  internal: z.boolean(),
  newStatus: Status.optional(),
});

/** The staff user's id, or null when the session is missing or not in `staff`. */
export async function staffUserId(session: SupabaseClient): Promise<string | null> {
  const { data, error } = await session.auth.getUser();
  if (error || !data.user) return null;
  const { data: isStaff, error: rpcError } = await session.rpc("is_staff");
  if (rpcError || isStaff !== true) return null;
  return data.user.id;
}

const forbidden = { ok: false, error: "forbidden" } as const;
const invalid = { ok: false, error: "invalid" } as const;
const notFound = { ok: false, error: "not_found" } as const;
const failed = { ok: false, error: "failed" } as const;

const caseLink = (number: string, token: string) => `${appUrl()}/c/${number}#k=${token}`;

/** Sends one email within the budget; true when it was sent. */
async function trySend(to: string, mail: { subject: string; text: string }): Promise<boolean> {
  try {
    await withinBudget(mailSendBudgetMs(), () => sendMail(to, mail.subject, mail.text));
    return true;
  } catch {
    return false;
  }
}

/** Clears "correo no enviado" once the email with the ticket's new link is sent. */
async function clearNotifyFailed(number: string): Promise<void> {
  const { error } = await getSupabaseAdmin().from("tickets").update({ notify_failed_at: null }).eq("number", number);
  if (error) console.error(`staff: mail sent but flag not cleared for ${number}`);
}

/**
 * A reply (internal false) or an internal note. A reply issues a new case link,
 * revoking the ticket's earlier ones in the same transaction (one active link
 * per ticket; only hashes are stored, so an old token cannot be resent), and
 * emails it. The RPC sets "correo no enviado" with the new link; only a sent
 * email clears it, so a failure, a timeout or a crash leaves it set.
 * A note sends nothing and leaves the links and the mark alone.
 */
export async function staffReply(
  session: SupabaseClient,
  number: string,
  body: string,
  internal: boolean,
  newStatus?: TicketStatus,
): Promise<ActionResult<{ mailed: boolean }>> {
  const userId = await staffUserId(session);
  if (!userId) return forbidden;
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
  const mailed = await trySend(contact_email, staffReplyEmail(input.data.number, caseLink(input.data.number, link.token)));
  // The RPC set the mark with the new link; only a sent email clears it.
  if (mailed) await clearNotifyFailed(input.data.number);
  else console.error(`staff: reply mail not sent for ${input.data.number}`);
  return { ok: true, mailed };
}

export async function setStatus(session: SupabaseClient, number: string, status: TicketStatus): Promise<ActionResult> {
  const userId = await staffUserId(session);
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
 * Revokes every active link, creates one and emails it. The RPC sets
 * notify_failed_at in the same transaction; it is cleared only after that
 * email is sent, so a failure, a timeout or a crash leaves it set.
 */
export async function reissueLink(session: SupabaseClient, number: string): Promise<ActionResult<{ mailed: boolean }>> {
  const userId = await staffUserId(session);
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
  const mailed = await trySend(contact_email, caseCreatedEmail(input.data, caseLink(input.data, token)));
  if (mailed) await clearNotifyFailed(input.data);
  else console.error(`staff: reissued link mail not sent for ${input.data}`);
  return { ok: true, mailed };
}

export async function deleteTicket(session: SupabaseClient, number: string): Promise<ActionResult> {
  const userId = await staffUserId(session);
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
  return data === true ? { ok: true } : notFound;
}
