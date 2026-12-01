import "server-only";
// The sender's access to one case through its link token (spec §5.6). The
// token comes from the page's URL fragment in a POST body; only its SHA-256 is
// compared. Neither the token nor its hash is logged or used in a rate-limit
// key (the link id is). Logs name only the ticket number and source (rule 7).
//
// Every invalid case (unknown number, revoked token, another ticket's token,
// malformed input) takes the same path: hash, one lookup by hash and number,
// no row. Callers answer all of them with the same 404.
import { signedViewUrls } from "./attachment-storage";
import { safeErrorCode } from "./log-codes";
import { attachmentsEnabled, heicEnabled, mailSendBudgetMs, ownerNotifyAddress } from "./env";
import { sendMail } from "./mail";
import { withinBudget } from "./mail-budget";
import { ownerNotifyEmail } from "./mail-templates";
import type { Source } from "./signing";
import { statusAfterRequesterReply, type TicketStatus } from "./status";
import { getSupabaseAdmin } from "./supabase-admin";
import { hitRateLimit } from "./tickets";
import { hashToken } from "./tokens";

export const CASE_LIMITS = {
  read: { limit: 60, windowSeconds: 3600 },
  reply: { limit: 10, windowSeconds: 3600 },
  // Photo attachments (addendum §5.2): slot requests and confirm calls per link.
  attach: { limit: 10, windowSeconds: 3600 },
  confirm: { limit: 10, windowSeconds: 3600 },
} as const;

export { REQUESTER_REPLY_MAX as REPLY_MAX } from "@/lib/ticket-labels";

/** The case read was over the per-link limit. */
export class CaseRateLimitedError extends Error {
  constructor() {
    super("rate_limited");
  }
}

/** A ready image attached to a message, with a 60-second signed view URL made for this request. */
export type CaseAttachment = { id: string; url: string; width: number; height: number };
export type CaseMessage = {
  author: "staff" | "requester";
  body: string;
  created_at: string;
  attachments: CaseAttachment[];
};
export type CaseView = {
  subject: string;
  status: TicketStatus;
  firstName: string;
  /** ATTACHMENTS_ENABLED: the page shows the picker and thumbnails only when true. */
  attachmentsEnabled: boolean;
  /** HEIC_ENABLED: whether the picker offers and names HEIC. */
  heicEnabled: boolean;
  messages: CaseMessage[];
};
export type ReplyResult = "ok" | "refused" | "not_found" | "rate_limited";

export type ActiveLink = {
  linkId: string;
  ticketId: string;
  status: TicketStatus;
  subject: string;
  contactName: string;
};

// Inputs longer than these cannot be a ticket number or a token; they are
// looked up as the empty string, so they take the same path as any other miss.
const MAX_NUMBER = 32;
const MAX_TOKEN = 256;

const asInput = (value: unknown, max: number): string =>
  typeof value === "string" && value.length <= max ? value : "";

/** The active link for this number and token, or null. Always hashes and looks up. */
export async function findActiveLink(number: unknown, token: unknown): Promise<ActiveLink | null> {
  const hash = hashToken(asInput(token, MAX_TOKEN));
  const { data, error } = await getSupabaseAdmin()
    .from("case_links")
    .select("id, ticket_id, tickets!inner(number, status, subject, contact_name)")
    .eq("token_hash", hash)
    .is("revoked_at", null)
    .eq("tickets.number", asInput(number, MAX_NUMBER))
    .maybeSingle();
  if (error) throw new Error(`case link lookup failed: ${error.code}`);
  if (!data) return null;
  const ticket = data.tickets as unknown as { status: TicketStatus; subject: string; contact_name: string };
  return {
    linkId: data.id as string,
    ticketId: data.ticket_id as string,
    status: ticket.status,
    subject: ticket.subject,
    contactName: ticket.contact_name,
  };
}

/**
 * The ticket's oldest non-revoked link (the one made at intake), for a ticket
 * with this number from this source, or null. No token: only the signed
 * intake routes call it, with a number of their own source.
 */
export async function findIntakeLink(source: Source, number: string): Promise<ActiveLink | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("case_links")
    .select("id, ticket_id, tickets!inner(number, source, status, subject, contact_name)")
    .is("revoked_at", null)
    .eq("tickets.number", number)
    .eq("tickets.source", source)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`case link lookup failed: ${error.code}`);
  if (!data) return null;
  const ticket = data.tickets as unknown as { status: TicketStatus; subject: string; contact_name: string };
  return {
    linkId: data.id as string,
    ticketId: data.ticket_id as string,
    status: ticket.status,
    subject: ticket.subject,
    contactName: ticket.contact_name,
  };
}

/** The first word of the contact name; the page never shows more of it. */
export function firstNameOf(contactName: string): string {
  return contactName.trim().split(/\s+/)[0] ?? "";
}

type AttachmentRow = { id: string; message_id: string; storage_path: string; width: number; height: number };

/**
 * The ready images attached to the given messages of this ticket, by message
 * id, each with a 60-second signed view URL. Every path is signed in one call,
 * per request (never cached; SEC-NEXT-006). Empty while ATTACHMENTS_ENABLED is off.
 */
async function messageAttachments(ticketId: string, messageIds: string[]): Promise<Map<string, CaseAttachment[]>> {
  const byMessage = new Map<string, CaseAttachment[]>();
  if (!attachmentsEnabled() || messageIds.length === 0) return byMessage;
  const { data, error } = await getSupabaseAdmin()
    .from("attachments")
    .select("id, message_id, storage_path, width, height")
    .eq("ticket_id", ticketId)
    .eq("status", "ready")
    .not("message_id", "is", null)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error(`case attachments lookup failed: ${error.code}`);
  // At most 20 rows per ticket. Only images of the listed (non-internal) messages.
  const listed = new Set(messageIds);
  const rows = ((data ?? []) as AttachmentRow[]).filter((r) => listed.has(r.message_id));
  let urls: Map<string, string>;
  try {
    urls = await signedViewUrls(rows.map((r) => r.storage_path));
  } catch (error) {
    // A Storage failure must not hide the case: the messages go out without their images.
    console.error(`case: attachment URLs not signed [${safeErrorCode(error)}]`);
    return byMessage;
  }
  for (const r of rows) {
    const url = urls.get(r.storage_path);
    if (!url) continue;
    const list = byMessage.get(r.message_id) ?? [];
    list.push({ id: r.id, url, width: r.width, height: r.height });
    byMessage.set(r.message_id, list);
  }
  return byMessage;
}

/**
 * The case for a valid, active link: subject, status, the sender's first name
 * and the non-internal messages, oldest first, each with its ready images.
 * Null for any invalid link. Throws CaseRateLimitedError past the per-link
 * read limit (checked before any image URL is signed).
 */
export async function getCase(number: unknown, token: unknown): Promise<CaseView | null> {
  const link = await findActiveLink(number, token);
  if (!link) return null;
  const { read } = CASE_LIMITS;
  if (!(await hitRateLimit(`case:read:${link.linkId}`, read.limit, read.windowSeconds))) {
    throw new CaseRateLimitedError();
  }
  const { data, error } = await getSupabaseAdmin()
    .from("messages")
    .select("id, author, body, created_at")
    .eq("ticket_id", link.ticketId)
    .eq("internal", false)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error(`case messages lookup failed: ${error.code}`);
  const messages = data ?? [];
  const images = await messageAttachments(link.ticketId, messages.map((m) => m.id as string));
  return {
    subject: link.subject,
    status: link.status,
    firstName: firstNameOf(link.contactName),
    attachmentsEnabled: attachmentsEnabled(),
    heicEnabled: attachmentsEnabled() && heicEnabled(),
    // The message id is used only to group the images; it is not sent.
    messages: messages.map((m) => ({
      author: m.author as CaseMessage["author"],
      body: m.body as string,
      created_at: m.created_at as string,
      attachments: images.get(m.id as string) ?? [],
    })),
  };
}

/**
 * A sender's reply, with up to 3 attachment ids (ready images of this ticket
 * and link). The caller has already checked Turnstile, the body (at most 5000
 * characters; blank only with ids) and the shape of the ids. Order: link
 * (not_found), per-link limit (rate_limited), status rule (refused for closed),
 * then one transaction that stores the message, links the images, applies the
 * status and audits it; it answers invalid_attachments or invalid_body and
 * stores nothing when the ids or the body do not hold. The owner is notified
 * after commit with the number and source only; a failed notice never undoes the reply.
 */
export async function requesterReply(
  number: unknown,
  token: unknown,
  body: string,
  attachmentIds: string[] = [],
): Promise<ReplyResult | "invalid_attachments" | "invalid_body"> {
  const link = await findActiveLink(number, token);
  if (!link) return "not_found";
  const { reply } = CASE_LIMITS;
  if (!(await hitRateLimit(`case:reply:${link.linkId}`, reply.limit, reply.windowSeconds))) {
    return "rate_limited";
  }
  const next = statusAfterRequesterReply(link.status);
  if (next === "refused") return "refused";

  const { data, error } = await getSupabaseAdmin().rpc("requester_reply", {
    p_link_id: link.linkId,
    p_body: body,
    p_status: next,
    p_attachment_ids: attachmentIds,
  });
  if (error) throw new Error(`requester_reply failed: ${error.code}`);
  if (data === null) return "not_found";
  const result = data as
    | { result: "closed" | "invalid_attachments" | "invalid_body" }
    | { result: "ok"; number: string; source: Source };
  if (result.result !== "ok") return result.result === "closed" ? "refused" : result.result;

  try {
    await withinBudget(mailSendBudgetMs(), async () => {
      const mail = ownerNotifyEmail(result.number, result.source, "respuesta");
      await sendMail(ownerNotifyAddress(), mail.subject, mail.text, mail.html);
    });
  } catch {
    console.error(`case: owner notice not sent for ${result.number} (${result.source})`);
  }
  return "ok";
}
