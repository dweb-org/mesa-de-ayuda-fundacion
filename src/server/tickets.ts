// Intake: create a ticket from a signed case, and erase a sender's tickets.
// Logs name only the ticket number and the source (rule 7).
import { createHash } from "node:crypto";
import { appUrl, mailSendBudgetMs, ownerNotifyAddress } from "./env";
import type { EraseRequest, IntakeCase } from "./intake-schema";
import { sendMail } from "./mail";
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

/** Runs send, rejecting when it has not finished within ms. */
async function withinBudget(ms: number, send: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("mail_timeout")), ms);
  });
  try {
    await Promise.race([send(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function createTicketFromIntake(
  source: Source,
  input: IntakeCase,
): Promise<{ number: string; created: boolean }> {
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
  if (!result.created) return result;

  // After commit: mail never undoes the ticket. The ticket was created with
  // notify_failed_at set (the inbox shows "correo no enviado"); only a
  // confirmed sender email clears it. A missing mail setting, a failure or a
  // send that outlasts the budget leaves it set. The owner's notice never
  // touches the flag.
  const { number } = result;
  const budgetMs = mailSendBudgetMs();
  const [toSender, toOwner] = await Promise.allSettled([
    withinBudget(budgetMs, async () => {
      const mail = caseCreatedEmail(number, `${appUrl()}/c/${number}#k=${token}`);
      await sendMail(input.email, mail.subject, mail.text);
    }),
    withinBudget(budgetMs, async () => {
      const mail = ownerNotifyEmail(number, source, "nuevo");
      await sendMail(ownerNotifyAddress(), mail.subject, mail.text);
    }),
  ]);
  if (toSender.status === "fulfilled") {
    const { error: clearError } = await db.from("tickets").update({ notify_failed_at: null }).eq("number", number);
    if (clearError) console.error(`intake: sender mail sent but flag not cleared for ${number} (${source})`);
  } else {
    console.error(`intake: sender mail not sent for ${number} (${source})`);
  }
  if (toOwner.status === "rejected") {
    console.error(`intake: owner notice not sent for ${number} (${source})`);
  }
  return result;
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
