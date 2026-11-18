import "server-only";
// Intake: create a ticket from a signed case, and erase a sender's tickets.
// Logs name only the ticket number and the source (rule 7).
import { createHash } from "node:crypto";
import { appUrl, mailSendBudgetMs, ownerNotifyAddress } from "./env";
import type { EraseRequest, IntakeCase } from "./intake-schema";
import { sendMail } from "./mail";
import { withinBudget } from "./mail-budget";
import { caseCreatedEmail, ownerNotifyEmail } from "./mail-templates";
import type { Source } from "./signing";
import { getSupabaseAdmin } from "./supabase-admin";
import { newCaseToken } from "./tokens";

/** The request_id was already used by the other kind of intake request. */
export class RequestIdInUseError extends Error {
  constructor() {
    super("request_id_in_use");
  }
}

/** The case request was seen before, but its ticket has since been erased. */
export class TicketErasedError extends Error {
  constructor() {
    super("erased");
  }
}

const REQUEST_ID_IN_USE = "MA001";

export const INTAKE_LIMITS = {
  perSource: { limit: 60, windowSeconds: 60 },
  perSender: { limit: 5, windowSeconds: 3600 },
} as const;

/** True when the call is allowed. Counts one hit. */
export async function hitRateLimit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin().rpc("hit_rate_limit", {
    p_key: key,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) throw new Error(`hit_rate_limit failed: ${error.code}`);
  return data === true;
}

/** True when the current window is below the limit, so one more hit would be allowed. Counts nothing. */
export async function peekRateLimit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin().rpc("peek_rate_limit", {
    p_key: key,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) throw new Error(`peek_rate_limit failed: ${error.code}`);
  return data === true;
}

/** Rate-limit key for one sender. The reference is hashed so it is not kept after erasure. */
export function senderLimitKey(source: Source, senderRef: string): string {
  return `intake:sender:${source}:${createHash("sha256").update(senderRef).digest("hex")}`;
}

/**
 * A case request already seen for this source, looked up before the per-sender
 * rate limit so a site's retry always gets its answer: the ticket number, or
 * "erased" when the ticket was deleted since. Null when the request is new.
 */
export async function findCaseRequest(
  source: Source,
  requestId: string,
): Promise<{ number: string } | "erased" | null> {
  const db = getSupabaseAdmin();
  const { data: request, error } = await db
    .from("intake_requests")
    .select("ticket_id")
    .eq("source", source)
    .eq("request_id", requestId)
    .eq("kind", "case")
    .maybeSingle();
  if (error) throw new Error(`intake_requests lookup failed: ${error.code}`);
  if (!request) return null;
  if (request.ticket_id === null) return "erased";
  const { data: ticket, error: ticketError } = await db
    .from("tickets")
    .select("number")
    .eq("id", request.ticket_id)
    .maybeSingle();
  if (ticketError) throw new Error(`tickets lookup failed: ${ticketError.code}`);
  // Deleted between the two reads: the row's ticket_id is now null.
  return ticket ? { number: ticket.number as string } : "erased";
}

export type IntakeResult = {
  number: string;
  created: boolean;
  /**
   * For a new ticket, sends the sender's and the owner's emails. The route
   * runs it with after() once the response is out, so a site never waits on
   * SMTP. Null on a repeat, which sends nothing.
   */
  sendEmails: (() => Promise<void>) | null;
};

export async function createTicketFromIntake(source: Source, input: IntakeCase): Promise<IntakeResult> {
  const db = getSupabaseAdmin();
  const { token, hash } = newCaseToken();
  const { data, error } = await db.rpc("create_ticket_from_intake", {
    p_source: source,
    p_request_id: input.request_id,
    p_sender_kind: input.sender_kind,
    p_sender_ref: input.sender_ref,
    p_name: input.name,
    p_email: input.email,
    p_category: input.category,
    p_subject: input.subject,
    p_message: input.message,
    p_context: input.context ?? null,
    p_token_hash: hash,
  });
  if (error?.code === REQUEST_ID_IN_USE) throw new RequestIdInUseError();
  if (error) throw new Error(`create_ticket_from_intake failed: ${error.code}`);
  const result = data as { number: string; created: boolean } | { created: false; erased: true };
  if ("erased" in result) throw new TicketErasedError();
  const { number, created } = result;
  if (!created) return { number, created, sendEmails: null };
  return { number, created, sendEmails: () => sendIntakeEmails(source, number, input.email, token, hash) };
}

/**
 * After commit: mail never undoes the ticket. The ticket was created with
 * notify_failed_at set (the inbox shows "correo no enviado"); only a confirmed
 * sender email clears it, and only while its link is the ticket's newest
 * (clear_notify_mark). A missing mail setting, a failure or a send that
 * outlasts the budget leaves it set. The owner's notice never touches the
 * flag. Never throws.
 */
async function sendIntakeEmails(
  source: Source,
  number: string,
  email: string,
  token: string,
  hash: string,
): Promise<void> {
  // The budget is read inside each async callback: a malformed MAIL_SEND_BUDGET_MS
  // then counts as a failed send (the mark stays set) instead of a throw.
  const [toSender, toOwner] = await Promise.allSettled([
    (async () =>
      withinBudget(mailSendBudgetMs(), async () => {
        const mail = caseCreatedEmail(number, `${appUrl()}/c/${number}#k=${token}`);
        await sendMail(email, mail.subject, mail.text);
      }))(),
    (async () =>
      withinBudget(mailSendBudgetMs(), async () => {
        const mail = ownerNotifyEmail(number, source, "nuevo");
        await sendMail(ownerNotifyAddress(), mail.subject, mail.text);
      }))(),
  ]);
  if (toSender.status === "fulfilled") {
    const { error } = await getSupabaseAdmin().rpc("clear_notify_mark", { p_number: number, p_token_hash: hash });
    if (error) console.error(`intake: sender mail sent but flag not cleared for ${number} (${source}): ${error.code}`);
  } else {
    console.error(`intake: sender mail not sent for ${number} (${source})`);
  }
  if (toOwner.status === "rejected") {
    console.error(`intake: owner notice not sent for ${number} (${source})`);
  }
}

export async function eraseSender(source: Source, input: EraseRequest): Promise<{ deleted: number }> {
  const { data, error } = await getSupabaseAdmin().rpc("erase_sender_from_intake", {
    p_source: source,
    p_request_id: input.request_id,
    p_sender_kind: input.sender_kind,
    p_sender_ref: input.sender_ref,
  });
  if (error?.code === REQUEST_ID_IN_USE) throw new RequestIdInUseError();
  if (error) throw new Error(`erase_sender_from_intake failed: ${error.code}`);
  return { deleted: data as number };
}
