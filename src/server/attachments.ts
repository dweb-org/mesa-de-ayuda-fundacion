import "server-only";
// Photo attachments from the case page (addendum §5.2), behind
// ATTACHMENTS_ENABLED (the routes check it). The sender is authorized by the
// case token, exactly as for a reply (case-access.ts): every invalid link is
// not_found, and the per-link limits are keyed by link id, never the token.
//
// 1. requestUploadSlots: pending rows (3 per message, 20 per ticket) and one
//    signed upload URL each into the private quarantine bucket.
// 2. The browser PUTs each file to its URL; the bucket checks only the
//    declared type and the 8 MiB limit.
// 3. confirmUploads: per id, in turn (never in parallel, so at most one HEIC
//    worker runs per request): download, check and re-encode (image-check.ts),
//    store the WebP in the clean bucket, mark ready, empty the quarantine.
//    A refused file is marked rejected with its reason and its object removed.
// 4. The reply links ready ids to its message (requester_reply).
//
// Logs carry codes only; never an id, path, token or file content (rule 7).
import { safeErrorCode } from "./log-codes";
import { createUploadUrl, downloadIncoming, INCOMING, incomingPath, putClean, removeObjects, CLEAN } from "./attachment-storage";
import { CASE_LIMITS, findActiveLink, type ActiveLink } from "./case-access";
import { ImageRejectedError, reencodeImage } from "./image-check";
import { getSupabaseAdmin } from "./supabase-admin";
import { hitRateLimit } from "./tickets";

export type SlotResult =
  | { result: "ok"; slots: { id: string; uploadUrl: string }[] }
  | { result: "not_found" | "rate_limited" | "closed" | "limit" };

export type ConfirmResult = { result: "ok"; ready: string[]; rejected: string[] } | { result: "not_found" | "rate_limited" };

type RejectReason = "type" | "size" | "decode" | "missing" | "expired";

/** A pending upload older than this is refused at confirm (the sweep removes it later). */
const PENDING_MAX_AGE_MS = 3_600_000;

/** Pending rows and signed upload URLs for `count` images (the route has checked 1–3). */
export async function requestUploadSlots(number: unknown, token: unknown, count: number): Promise<SlotResult> {
  const link = await findActiveLink(number, token);
  if (!link) return { result: "not_found" };
  const { attach } = CASE_LIMITS;
  if (!(await hitRateLimit(`case:attach:${link.linkId}`, attach.limit, attach.windowSeconds))) {
    return { result: "rate_limited" };
  }

  const { data, error } = await getSupabaseAdmin().rpc("attachments_create_slots", {
    p_link_id: link.linkId,
    p_count: count,
  });
  if (error) throw new Error(`attachments_create_slots failed: ${error.code}`);
  if (data === null) return { result: "not_found" };
  const created = data as { result: "closed" | "limit" } | { result: "ok"; ticket_id: string; ids: string[] };
  if (created.result !== "ok") return { result: created.result };

  const slots: { id: string; uploadUrl: string }[] = [];
  for (const id of created.ids) {
    slots.push({ id, uploadUrl: await createUploadUrl(incomingPath(created.ticket_id, id)) });
  }
  return { result: "ok", slots };
}

async function setResult(
  link: ActiveLink,
  id: string,
  outcome: { ready: true; width: number; height: number; bytes: number } | { ready: false; reason: RejectReason },
): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin().rpc("attachment_set_result", {
    p_link_id: link.linkId,
    p_id: id,
    p_ready: outcome.ready,
    p_width: outcome.ready ? outcome.width : null,
    p_height: outcome.ready ? outcome.height : null,
    p_bytes: outcome.ready ? outcome.bytes : null,
    p_reason: outcome.ready ? null : outcome.reason,
  });
  if (error) throw new Error(`attachment_set_result failed: ${error.code}`);
  return data === true;
}

/** Removes objects whose removal may fail without failing the request; the daily sweep retries. */
async function removeQuietly(bucket: string, paths: string[]): Promise<void> {
  try {
    await removeObjects(bucket, paths);
  } catch (error) {
    console.error(`attachments: object not removed [${safeErrorCode(error)}]`);
  }
}

/** Checks one pending upload of this link; true when it ends ready. */
async function confirmOne(link: ActiveLink, id: string, row: { storage_path: string; created_at: string }): Promise<boolean> {
  const quarantine = incomingPath(link.ticketId, id);
  const reject = async (reason: RejectReason): Promise<false> => {
    await setResult(link, id, { ready: false, reason });
    await removeQuietly(INCOMING, [quarantine]);
    return false;
  };

  if (Date.now() - new Date(row.created_at).getTime() > PENDING_MAX_AGE_MS) return reject("expired");
  const bytes = await downloadIncoming(quarantine);
  if (!bytes) return reject("missing");

  let clean: Awaited<ReturnType<typeof reencodeImage>>;
  try {
    clean = await reencodeImage(bytes);
  } catch (error) {
    if (error instanceof ImageRejectedError) return reject(error.reason);
    throw error;
  }

  await putClean(row.storage_path, clean.webp);
  let marked: boolean;
  try {
    marked = await setResult(link, id, { ready: true, width: clean.width, height: clean.height, bytes: clean.bytes });
  } catch (error) {
    // The row stays pending; do not leave its clean object behind.
    await removeQuietly(CLEAN, [row.storage_path]);
    throw error;
  }
  if (!marked) {
    // The row stopped being pending meanwhile (another confirm, or the sweep).
    await removeQuietly(CLEAN, [row.storage_path]);
    return false;
  }
  await removeQuietly(INCOMING, [quarantine]);
  return true;
}

/**
 * Checks the uploads `ids` (the route has checked 1–3 distinct UUIDs). An id
 * that is not a pending row of this link (another ticket's or link's, unknown,
 * already done) goes to `rejected` and is not touched.
 */
export async function confirmUploads(number: unknown, token: unknown, ids: string[]): Promise<ConfirmResult> {
  const link = await findActiveLink(number, token);
  if (!link) return { result: "not_found" };
  const { confirm } = CASE_LIMITS;
  if (!(await hitRateLimit(`case:confirm:${link.linkId}`, confirm.limit, confirm.windowSeconds))) {
    return { result: "rate_limited" };
  }

  const { data, error } = await getSupabaseAdmin()
    .from("attachments")
    .select("id, storage_path, created_at")
    .in("id", ids)
    .eq("link_id", link.linkId)
    .eq("ticket_id", link.ticketId)
    .eq("status", "pending");
  if (error) throw new Error(`attachment lookup failed: ${error.code}`);
  const pending = new Map((data ?? []).map((r) => [r.id as string, r as { storage_path: string; created_at: string }]));

  const ready: string[] = [];
  const rejected: string[] = [];
  for (const id of ids) {
    const row = pending.get(id);
    if (row && (await confirmOne(link, id, row))) ready.push(id);
    else rejected.push(id);
  }
  return { result: "ok", ready, rejected };
}
