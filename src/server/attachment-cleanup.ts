import "server-only";
// Deleting attachment files (addendum §5.4). Deleting an attachments row, by
// any path (a ticket's cascade or the expiry below), queues its clean and
// quarantine paths in storage_deletions in the same transaction (migration
// 20261118000016). drainStorageDeletions deletes the queued objects and the
// rows that succeeded; a failed call leaves its rows queued with one more
// attempt, and the daily cron drains again. Logs carry a bucket, a count and a
// code only; never a path, id or ticket number (rule 7).
import { CLEAN, INCOMING, removeObjects } from "./attachment-storage";
import { safeErrorCode } from "./log-codes";
import { getSupabaseAdmin } from "./supabase-admin";

/** Paths per row-delete request, so the filter stays well inside a URL's length. */
const DELETE_CHUNK = 50;

type Queued = { bucket: string; storage_path: string };

async function forget(bucket: string, paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += DELETE_CHUNK) {
    const { error } = await getSupabaseAdmin()
      .from("storage_deletions")
      .delete()
      .eq("bucket", bucket)
      .in("storage_path", paths.slice(i, i + DELETE_CHUNK));
    if (error) throw new Error(`storage_deletions delete failed: ${error.code}`);
  }
}

async function countFailed(bucket: string, paths: string[]): Promise<void> {
  const { error } = await getSupabaseAdmin().rpc("storage_deletions_failed", { p_bucket: bucket, p_paths: paths });
  if (error) throw new Error(`storage_deletions_failed failed: ${error.code}`);
}

/**
 * Deletes up to `limit` queued objects, oldest first, with one Storage call
 * per bucket. Returns how many were deleted and how many rows remain queued.
 * A missing object counts as deleted (Storage reports no error for it).
 */
export async function drainStorageDeletions(limit = 500): Promise<{ deleted: number; pending: number }> {
  const db = getSupabaseAdmin();
  const { data, error } = await db
    .from("storage_deletions")
    .select("bucket, storage_path")
    .order("requested_at")
    .order("bucket")
    .order("storage_path")
    .limit(limit);
  if (error) throw new Error(`storage_deletions lookup failed: ${error.code}`);

  let deleted = 0;
  for (const bucket of [CLEAN, INCOMING]) {
    const paths = ((data ?? []) as Queued[]).filter((r) => r.bucket === bucket).map((r) => r.storage_path);
    if (paths.length === 0) continue;
    try {
      await removeObjects(bucket, paths);
    } catch (removeError) {
      console.error(`cleanup: ${paths.length} files not removed from ${bucket} [${safeErrorCode(removeError)}]`);
      await countFailed(bucket, paths);
      continue;
    }
    await forget(bucket, paths);
    deleted += paths.length;
  }

  const { count, error: countError } = await db
    .from("storage_deletions")
    .select("storage_path", { count: "exact", head: true });
  if (countError) throw new Error(`storage_deletions lookup failed: ${countError.code}`);
  return { deleted, pending: count ?? 0 };
}

/**
 * The daily attachment sweep: deletes expired rows (pending and rejected
 * after 1 hour, unattached ready after 24 hours; their files are queued by the
 * trigger), then queues quarantine objects older than 1 hour, whether or not
 * a row still names them.
 */
export async function sweepAttachments(now: Date): Promise<void> {
  const db = getSupabaseAdmin();
  const { error } = await db.rpc("attachments_expire", { p_now: now.toISOString() });
  if (error) throw new Error(`attachments_expire failed: ${error.code}`);
  const { error: queueError } = await db.rpc("attachments_queue_stale_incoming", { p_now: now.toISOString() });
  if (queueError) throw new Error(`attachments_queue_stale_incoming failed: ${queueError.code}`);
}
