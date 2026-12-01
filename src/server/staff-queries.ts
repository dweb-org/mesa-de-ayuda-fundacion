import "server-only";
// Reads for the staff pages, through the caller's own session (RLS limits them
// to staff). Each returns only the fields its screen renders.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  SENDER_KIND_VALUES,
  SOURCE_VALUES,
  TICKET_NUMBER,
  TICKET_STATUSES,
  type SenderKind,
  type TicketSource,
  type TicketStatus,
} from "@/lib/ticket-labels";
import { attachmentsEnabled } from "./env";

export const INBOX_PAGE_SIZE = 20;

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(first, z.enum(values).optional().catch(undefined));

export const InboxFilters = z.object({
  status: optionalEnum(TICKET_STATUSES),
  source: optionalEnum(SOURCE_VALUES),
  kind: optionalEnum(SENDER_KIND_VALUES),
  q: z.preprocess(first, z.string().trim().max(150).optional().catch(undefined)),
  page: z.preprocess(first, z.coerce.number().int().min(1).max(10_000).catch(1).default(1)),
});
export type InboxFilters = z.infer<typeof InboxFilters>;

export type InboxRow = {
  number: string;
  subject: string;
  source: TicketSource;
  sender_kind: SenderKind;
  status: TicketStatus;
  created_at: string;
  last_activity_at: string;
  notify_failed_at: string | null;
};

/** A PostgREST `or` value: quoted, without LIKE wildcards or quote characters. */
function likeTerm(q: string): string {
  return `"%${q.replace(/[%_\\"]/g, " ")}%"`;
}

export async function listTickets(
  session: SupabaseClient,
  f: InboxFilters,
): Promise<{ rows: InboxRow[]; total: number }> {
  let query = session
    .from("tickets")
    .select("number, subject, source, sender_kind, status, created_at, last_activity_at, notify_failed_at", {
      count: "exact",
    });
  if (f.status) query = query.eq("status", f.status);
  if (f.source) query = query.eq("source", f.source);
  if (f.kind) query = query.eq("sender_kind", f.kind);
  if (f.q) query = query.or(`number.ilike.${likeTerm(f.q)},subject.ilike.${likeTerm(f.q)}`);
  const from = (f.page - 1) * INBOX_PAGE_SIZE;
  const { data, count, error } = await query
    .order("last_activity_at", { ascending: false })
    .order("number", { ascending: false })
    .range(from, from + INBOX_PAGE_SIZE - 1);
  // A page past the end is not an error: it is empty.
  if (error && error.code !== "PGRST103") throw new Error(`tickets list failed: ${error.code}`);
  return { rows: (data ?? []) as InboxRow[], total: count ?? 0 };
}

export async function statusCounts(session: SupabaseClient): Promise<Record<TicketStatus, number>> {
  const entries = await Promise.all(
    TICKET_STATUSES.map(async (status) => {
      const { count, error } = await session
        .from("tickets")
        .select("id", { count: "exact", head: true })
        .eq("status", status);
      if (error) throw new Error(`tickets count failed: ${error.code}`);
      return [status, count ?? 0] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<TicketStatus, number>;
}

export type TicketDetail = {
  number: string;
  subject: string;
  status: TicketStatus;
  source: TicketSource;
  sender_kind: SenderKind;
  sender_ref: string;
  category: string;
  contact_name: string;
  contact_email: string;
  created_at: string;
  last_activity_at: string;
  resolved_at: string | null;
  closed_at: string | null;
  notify_failed_at: string | null;
  messages: {
    id: string;
    author: "staff" | "requester";
    /** The staff author's display name (removed members included); null for requester messages and staff messages without an author. */
    author_name: string | null;
    body: string;
    internal: boolean;
    created_at: string;
    /** Ready images of the message (no URL: the page asks attachmentUrls for 60-second ones). */
    attachments: TicketAttachment[];
  }[];
};

export type TicketAttachment = { id: string; width: number; height: number };

type AttachmentRow = TicketAttachment & { status: string; created_at: string };

/**
 * The ticket and its thread, oldest message first, each message with its
 * ready images (through RLS: the staff select policy on attachments; none
 * while ATTACHMENTS_ENABLED is off) and its staff author's name (through RLS:
 * the staff select policy on staff); null when it does not exist.
 */
export async function getTicket(session: SupabaseClient, number: string): Promise<TicketDetail | null> {
  if (!TICKET_NUMBER.test(number)) return null;
  const { data, error } = await session
    .from("tickets")
    .select(
      "number, subject, status, source, sender_kind, sender_ref, category, contact_name, contact_email, " +
        "created_at, last_activity_at, resolved_at, closed_at, notify_failed_at, " +
        "messages (id, author, staff_user_id, body, internal, created_at, attachments (id, width, height, status, created_at))",
    )
    .eq("number", number)
    .order("created_at", { referencedTable: "messages", ascending: true })
    .maybeSingle();
  if (error) throw new Error(`ticket read failed: ${error.code}`);
  if (!data) return null;
  const ticket = data as unknown as Omit<TicketDetail, "messages"> & {
    messages: (Omit<TicketDetail["messages"][number], "attachments" | "author_name"> & {
      staff_user_id: string | null;
      attachments: AttachmentRow[] | null;
    })[];
  };
  const names = await staffNames(session);
  const enabled = attachmentsEnabled();
  return {
    ...ticket,
    messages: ticket.messages.map(({ attachments, staff_user_id, ...m }) => ({
      ...m,
      author_name: staff_user_id ? (names.get(staff_user_id) ?? null) : null,
      attachments: enabled
        ? (attachments ?? [])
            .filter((a) => a.status === "ready")
            .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
            .map((a) => ({ id: a.id, width: a.width, height: a.height }))
        : [],
    })),
  };
}

/** Display names of every staff member, removed ones included, by user id. */
async function staffNames(session: SupabaseClient): Promise<Map<string, string>> {
  const { data, error } = await session.from("staff").select("user_id, display_name");
  if (error) throw new Error(`staff names read failed: ${error.code}`);
  return new Map((data ?? []).map((r: { user_id: string; display_name: string }) => [r.user_id, r.display_name]));
}
