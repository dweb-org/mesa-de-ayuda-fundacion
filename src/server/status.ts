import "server-only";
// Status rules (design spec §5.4) and the timers of the daily jobs.
import type { TicketStatus } from "@/lib/ticket-labels";

export type { TicketStatus };

const DAY_MS = 24 * 60 * 60 * 1000;
export const AUTO_CLOSE_RESOLVED_DAYS = 14;
export const AUTO_CLOSE_WAITING_DAYS = 30;
export const RETENTION_MONTHS = 12;

type When = string | Date;

const ms = (d: When): number => new Date(d).getTime();

function plusMonths(d: When, months: number): number {
  const out = new Date(d);
  out.setUTCMonth(out.getUTCMonth() + months);
  return out.getTime();
}

/** A sender's reply reopens any ticket as waiting_on_staff; a closed one takes no replies. */
export function statusAfterRequesterReply(s: TicketStatus): TicketStatus | "refused" {
  return s === "closed" ? "refused" : "waiting_on_staff";
}

/** A staff reply waits on the person unless the owner picks another status. */
export function statusAfterStaffReply(_s: TicketStatus, chosen?: TicketStatus): TicketStatus {
  return chosen ?? "waiting_on_requester";
}

/**
 * Closes 14 days after resolved_at, or 30 days in waiting_on_requester after
 * last_activity_at. new and waiting_on_staff wait on the owner and never close by themselves.
 */
export function autoCloseDue(
  t: { status: TicketStatus; resolved_at: When | null; last_activity_at: When },
  now: Date,
): boolean {
  if (t.status === "resolved" && t.resolved_at !== null) {
    return now.getTime() > ms(t.resolved_at) + AUTO_CLOSE_RESOLVED_DAYS * DAY_MS;
  }
  if (t.status === "waiting_on_requester") {
    return now.getTime() > ms(t.last_activity_at) + AUTO_CLOSE_WAITING_DAYS * DAY_MS;
  }
  return false;
}

/** Deleted 12 months after closed_at, and any ticket 12 months after last_activity_at. */
export function retentionDue(t: { closed_at: When | null; last_activity_at: When }, now: Date): boolean {
  const n = now.getTime();
  if (t.closed_at !== null && n > plusMonths(t.closed_at, RETENTION_MONTHS)) return true;
  return n > plusMonths(t.last_activity_at, RETENTION_MONTHS);
}
