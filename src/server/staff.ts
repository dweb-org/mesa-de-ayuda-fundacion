import "server-only";
// Staff operations. Each takes the caller's own Supabase session client,
// checks it and its role with staffCaller() through that session (spec §5.2:
// a lector may read and add notes only; §5.5: within the session limits),
// validates its input, and only then writes with the service role. The
// server actions in
// staff-actions.ts pass the request's session; tests pass a signed-in client.
// Logs name only the ticket number (rule 7).
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { z } from "zod";
import { STAFF_BODY_MAX, TICKET_NUMBER, TICKET_STATUSES } from "@/lib/ticket-labels";
import { drainStorageDeletions } from "./attachment-cleanup";
import { signedViewUrls } from "./attachment-storage";
import { appUrl, attachmentsEnabled, mailSendBudgetMs } from "./env";
import { safeErrorCode } from "./log-codes";
import { sendMail } from "./mail";
import { endSession } from "./mfa-limit";
import { withinBudget } from "./mail-budget";
import { caseCreatedEmail, staffReplyEmail } from "./mail-templates";
import { nowSeconds, readSessionLimit, SESSION_COOKIE, SESSION_COOKIE_ATTRIBUTES, signSessionLimit } from "./session-limit";
import { statusAfterStaffReply, type TicketStatus } from "./status";
import { getSupabaseAdmin } from "./supabase-admin";
import { newCaseToken } from "./tokens";

export type ActionError =
  | "forbidden"
  | "invalid"
  | "not_found"
  | "failed"
  // Equipo (team.ts): the email already has an account, the last active admin, the caller themselves,
  // a failed invite whose Auth user could not be removed again (R35).
  | "exists"
  | "last_admin"
  | "self"
  | "orphan";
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
 * The caller's user id and role by membership only, or null when the session
 * is missing or the caller is not active staff at aal2 (staff_role() is null
 * unless is_staff()). It does not check the session limits: only the
 * two-factor step uses it, before the session-limit cookie exists. Fails
 * closed on any error.
 */
export async function staffMember(session: SupabaseClient): Promise<{ userId: string; role: StaffRole } | null> {
  const { data, error } = await session.auth.getUser();
  if (error || !data.user) return null;
  const { data: role, error: rpcError } = await session.rpc("staff_role");
  if (rpcError || (role !== "admin" && role !== "lector")) return null;
  return { userId: data.user.id, role };
}

/**
 * A staff check with the reason for a refusal: `expired` when the caller is
 * active staff but the session limits (spec §5.5) refused this browser's
 * session (already signed out), so a page says why.
 */
export type StaffAccess = { ok: true; userId: string; role: StaffRole } | { ok: false; expired: boolean };

/**
 * True when a login at `loginAt` (Unix seconds) is not before the member's
 * sessions_valid_after. Read with the service role: the column is not
 * granted to `authenticated`. is_staff() enforces the same cutoff in the
 * database; this is defence in depth. Throws when the lookup fails.
 */
async function loggedInAfterCutoff(userId: string, loginAt: number): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin()
    .from("staff")
    .select("sessions_valid_after")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`staff lookup failed: ${error.code}`);
  if (!data) return false;
  const cutoff = data.sessions_valid_after as string | null;
  if (cutoff === null) return true;
  const cutoffMs = Date.parse(cutoff);
  return Number.isFinite(cutoffMs) && loginAt * 1000 >= cutoffMs;
}

/**
 * Membership (staffMember) and then the session limits: this browser's
 * signed staff_session_limit cookie must name the caller, be active in the
 * last 30 minutes, be under 12 hours old, and carry a login time not before
 * sessions_valid_after. A missing cookie counts as expired. When the limits
 * refuse an active member, this browser's Supabase session is signed out
 * (scope "local", spec §5.5, ruling R25) and the cookie cleared, best effort
 * (clearing is a no-op while a Server Component renders). On success the
 * cookie is re-signed with a new last-activity time where cookies can be set
 * (a server action); while a Server Component renders that is a no-op (the
 * proxy re-signs on page requests). Fails closed on any error.
 */
export async function staffAccess(session: SupabaseClient): Promise<StaffAccess> {
  const member = await staffMember(session);
  if (!member) return { ok: false, expired: false };
  const now = nowSeconds();
  let store: Awaited<ReturnType<typeof cookies>>;
  try {
    store = await cookies();
  } catch {
    return { ok: false, expired: false };
  }
  const expire = async (): Promise<StaffAccess> => {
    await endSession(session);
    try {
      store.set(SESSION_COOKIE, "", { ...SESSION_COOKIE_ATTRIBUTES, maxAge: 0 });
    } catch {
      // Server Components cannot set cookies; the next sign-in replaces it.
    }
    return { ok: false, expired: true };
  };
  const check = readSessionLimit(store.get(SESSION_COOKIE)?.value, member.userId, now);
  if (!check.ok) return expire();
  try {
    if (!(await loggedInAfterCutoff(member.userId, check.loginAt))) return expire();
  } catch (error) {
    console.error(`staff: session cutoff check failed [${safeErrorCode(error)}]`);
    return { ok: false, expired: false };
  }
  try {
    store.set(SESSION_COOKIE, signSessionLimit({ userId: member.userId, loginAt: check.loginAt, lastAt: now }), {
      ...SESSION_COOKIE_ATTRIBUTES,
    });
  } catch {
    // Server Components cannot set cookies; the proxy re-signs on page requests.
  }
  return { ok: true, ...member };
}

/**
 * The caller's user id and role, or null when the session is missing, the
 * caller is not active staff at aal2, or the session limits refuse it
 * (staffAccess). Fails closed on any error.
 */
export async function staffCaller(session: SupabaseClient): Promise<{ userId: string; role: StaffRole } | null> {
  const access = await staffAccess(session);
  return access.ok ? { userId: access.userId, role: access.role } : null;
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
