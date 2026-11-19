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

/**
 * Per bucket, per drain call: no new single-path retry starts after this long.
 * It bounds only the single-path fallback of one bucket in one batch;
 * housekeeping checks its own 40 s budget only between batches, so a batch
 * can still end after that point (the cron route's maxDuration is 60 s).
 */
const SINGLE_RETRY_BUDGET_MS = 10_000;

/** Paths per row-delete request, so the filter stays well inside a URL's length. */
const DELETE_CHUNK = 50;

type Queued = { bucket: string; storage_path: string; attempts: number };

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

/** Removes `paths` in one Storage call; null when it succeeded, else the error. */
async function removeAll(bucket: string, paths: string[]): Promise<unknown> {
  try {
    await removeObjects(bucket, paths);
    return null;
  } catch (error) {
    return error ?? new Error("attachment storage failed: unknown");
  }
}

/**
 * Deletes up to `limit` queued objects and returns how many were deleted and
 * how many rows remain queued. Rows that have failed least go first (then the
 * oldest), so paths that keep failing cannot hold back fresh ones. Per bucket,
 * fresh rows (no failed attempt) are removed in one Storage call and
 * previously failed rows in another. When that second call fails and the
 * fresh call did not, its paths are tried alone, fewest attempts first, until
 * the first single-path failure or 10 s, so one path that keeps failing cannot
 * block the others for more than a few runs, and a Storage outage costs at most
 * two calls per bucket per batch. A path whose call failed gets one more
 * attempt and stays queued; a path the fallback did not reach keeps its count.
 * A missing object counts as deleted (Storage reports no error for it).
 */
export async function drainStorageDeletions(limit = 500): Promise<{ deleted: number; pending: number }> {
  const db = getSupabaseAdmin();
  const { data, error } = await db
    .from("storage_deletions")
    .select("bucket, storage_path, attempts")
    .order("attempts")
    .order("requested_at")
    .order("bucket")
    .order("storage_path")
    .limit(limit);
  if (error) throw new Error(`storage_deletions lookup failed: ${error.code}`);
  const rows = (data ?? []) as Queued[];

  let deleted = 0;
  for (const bucket of [CLEAN, INCOMING]) {
    const inBucket = rows.filter((r) => r.bucket === bucket);
    const fresh = inBucket.filter((r) => r.attempts === 0).map((r) => r.storage_path);
    const retried = inBucket.filter((r) => r.attempts > 0).map((r) => r.storage_path);
    const removed: string[] = [];
    const failed: string[] = [];
    let lastError: unknown = null;
    const attempt = async (paths: string[]): Promise<boolean> => {
      const removeError = await removeAll(bucket, paths);
      if (removeError) lastError = removeError;
      (removeError ? failed : removed).push(...paths);
      return !removeError;
    };

    const freshFailed = fresh.length > 0 && !(await attempt(fresh));
    if (retried.length > 0) {
      const groupError = await removeAll(bucket, retried);
      if (!groupError) {
        removed.push(...retried);
      } else if (freshFailed || retried.length === 1) {
        lastError = groupError;
        failed.push(...retried);
      } else {
        // Try each path alone (fewest attempts first), so one path that keeps
        // failing cannot block the others. Stop at the first failure or at the
        // time limit: Storage may be down, and then every call would fail.
        // Only the path whose own call failed gets one more attempt, so a path
        // that keeps failing sinks behind the others on the next run; the
        // paths not tried keep their count and come first next time.
        lastError = groupError;
        const until = Date.now() + SINGLE_RETRY_BUDGET_MS;
        for (const path of retried) {
          if (Date.now() >= until || !(await attempt([path]))) break;
        }
      }
    }

    if (failed.length > 0) {
      console.error(`cleanup: ${failed.length} files not removed from ${bucket} [${safeErrorCode(lastError)}]`);
      await countFailed(bucket, failed);
    }
    await forget(bucket, removed);
    deleted += removed.length;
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
