import "server-only";
// Daily housekeeping (spec §5.4, §5.8; addendum §5.4): auto-close, retention
// delete, rate-limit pruning and attachment file cleanup. The timers live in
// status.ts; this module reads the candidates, filters them with those rules
// and hands batches to DB functions
// (migration 20261118000009) that re-check and lock each row, so a run is
// idempotent and safe beside another run. No email is sent. Events hold counts
// only, never personal data.
import { drainStorageDeletions, sweepAttachments } from "./attachment-cleanup";
import { getSupabaseAdmin } from "./supabase-admin";
import { autoCloseDue, retentionDue, type TicketStatus } from "./status";

const PAGE = 500;
const BATCH = 100;
/** Queued file paths per drain; the cron drains batch after batch (addendum §5.4: files gone within a day). */
const FILE_BATCH = 500;
/**
 * No new file batch starts after this much of the run: the cron route's
 * maxDuration is 60 s, and one batch (one or two Storage calls per bucket and
 * the row deletes) takes seconds, which leaves a margin.
 */
const FILES_BUDGET_MS = 40_000;

type Row = {
  id: string;
  status: TicketStatus;
  resolved_at: string | null;
  closed_at: string | null;
  last_activity_at: string;
};

export type HousekeepingResult = {
  closed: number;
  deleted: number;
  pruned: number;
  files_deleted: number;
  files_pending: number;
};

/** Candidate rows in pages keyed by id, so rows deleted meanwhile cannot shift a page. */
async function* candidates(filter: (q: ReturnType<typeof base>) => ReturnType<typeof base>): AsyncGenerator<Row[]> {
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { data, error } = await filter(base()).gt("id", after).order("id").limit(PAGE);
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    if (rows.length === 0) return;
    yield rows;
    after = rows[rows.length - 1].id;
    if (rows.length < PAGE) return;
  }
}

function base() {
  return getSupabaseAdmin().from("tickets").select("id, status, resolved_at, closed_at, last_activity_at");
}

async function inBatches(rows: unknown[], fn: (batch: unknown[]) => Promise<number>): Promise<number> {
  let total = 0;
  for (let i = 0; i < rows.length; i += BATCH) total += await fn(rows.slice(i, i + BATCH));
  return total;
}

async function rpcCount(name: string, args: Record<string, unknown>): Promise<number> {
  const { data, error } = await getSupabaseAdmin().rpc(name, args);
  if (error) throw error;
  return Number(data);
}

export async function runHousekeeping(now: Date): Promise<HousekeepingResult> {
  const startedAt = Date.now();
  // Retention first: a stale ticket is deleted, not closed (closing would restart its clock).
  // Coarse database filter (a month inside the 12-month rule); retentionDue decides.
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 11);
  let deleted = 0;
  for await (const page of candidates((q) =>
    q.or(`closed_at.lt.${cutoff.toISOString()},last_activity_at.lt.${cutoff.toISOString()}`),
  )) {
    const due = page
      .filter((t) => retentionDue(t, now))
      .map((t) => ({ id: t.id, last_activity_at: t.last_activity_at, closed_at: t.closed_at }));
    deleted += await inBatches(due, (items) => rpcCount("housekeeping_delete", { p_items: items }));
  }

  let closed = 0;
  for await (const page of candidates((q) => q.in("status", ["resolved", "waiting_on_requester"]))) {
    const due = page
      .filter((t) => autoCloseDue(t, now))
      .map((t) => ({ id: t.id, last_activity_at: t.last_activity_at }));
    closed += await inBatches(due, (items) => rpcCount("housekeeping_close", { p_items: items }));
  }

  const pruned = await rpcCount("housekeeping_prune_rate_limits", { p_now: now.toISOString() });

  // Attachment files: expire quarantine leftovers and unattached images, then
  // delete every queued object (this run's, and earlier failures; addendum §5.4).
  // Runs whether or not ATTACHMENTS_ENABLED is on.
  await sweepAttachments(now);
  let files_deleted = 0;
  let files_pending: number;
  for (;;) {
    const batch = await drainStorageDeletions(FILE_BATCH);
    files_deleted += batch.deleted;
    files_pending = batch.pending;
    // Stop when the queue is empty, a batch made no progress (Storage failing;
    // the next run retries), or the time budget is spent.
    if (batch.pending === 0 || batch.deleted === 0 || Date.now() - startedAt >= FILES_BUDGET_MS) break;
  }

  const result = { closed, deleted, pruned, files_deleted, files_pending };
  const { error } = await getSupabaseAdmin()
    .from("ticket_events")
    .insert({ ticket_id: null, actor: "system", kind: "housekeeping", detail: result });
  if (error) throw error;
  return result;
}
