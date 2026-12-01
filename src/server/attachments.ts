import "server-only";
// Photo attachments from the case page (addendum §5.2), behind
// ATTACHMENTS_ENABLED (the routes check it). The sender is authorized by the
// case token, exactly as for a reply (case-access.ts): every invalid link is
// not_found, and the per-link limits are keyed by link id, never the token.
//
// 1. requestUploadSlots: pending rows (3 per message, 20 per ticket) and one
//    signed upload URL each into the private quarantine bucket. The intake
//    route asks for a new case's slots with createSlotsForLink (its link is
//    found by findIntakeLink, not by token).
// 2. The browser PUTs each file to its URL; the bucket checks only the
//    declared type and the 8 MiB limit.
// 3. confirmUploads: per id, in turn (never in parallel, so at most one HEIC
//    worker runs per request): download, check and re-encode (image-check.ts),
//    store the WebP in the clean bucket, mark ready, empty the quarantine.
//    A refused file is marked rejected with its reason and its object removed.
//    An id that is already ready and not yet attached (a repeated or a
//    concurrent confirm of the same upload) is reported ready, never rejected.
// 4. The reply links ready ids to its message (requester_reply). For a new
//    case's images, the signed intake confirm runs confirmForLink on the
//    intake link and attaches them to the first message (confirmIntakeUploads).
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

/** How long a confirm that lost the race for the clean object waits for the winner to finish. */
const CONCURRENT_WAIT_MS = 10_000;
const CONCURRENT_POLL_MS = 200;

/** Pending rows and signed upload URLs for `count` images (the route has checked 1–3). */
export async function requestUploadSlots(number: unknown, token: unknown, count: number): Promise<SlotResult> {
  const link = await findActiveLink(number, token);
  if (!link) return { result: "not_found" };
  return createSlotsForLink(link, count);
}

/**
 * Pending rows and signed upload URLs for `count` images (1–3; the database
 * refuses anything else as limit) on this link, within the per-link limit.
 * Used by the case page (requestUploadSlots) and by the intake route for a new case.
 */
export async function createSlotsForLink(link: ActiveLink, count: number): Promise<SlotResult> {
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

/**
 * Removes a clean object that no row keeps: the row stopped being pending
 * after this confirm stored the object. If the removal fails, the path is
 * queued in storage_deletions so the drain retries it, because the row may be
 * gone (its ticket deleted while this confirm ran) and its trigger's queue
 * entry already drained before the object existed. Safe to queue: confirm only
 * writes for pending rows and the path is this row's alone, so no ready row
 * can come to use it.
 */
async function discardUnkeptClean(path: string): Promise<void> {
  try {
    await removeObjects(CLEAN, [path]);
    return;
  } catch (error) {
    console.error(`attachments: object not removed [${safeErrorCode(error)}]`);
  }
  const { error } = await getSupabaseAdmin()
    .from("storage_deletions")
    .upsert({ bucket: CLEAN, storage_path: path }, { onConflict: "bucket,storage_path", ignoreDuplicates: true });
  if (error) {
    console.error(`attachments: object not queued [${safeErrorCode(new Error(`storage_deletions insert failed: ${error.code}`))}]`);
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

  if ((await putClean(row.storage_path, clean.webp)) === "exists") {
    // A concurrent confirm of the same upload stored the object first: it is
    // that confirm's to mark and keep. Wait until it leaves pending; the caller
    // then reports it by its final state.
    await waitWhilePending(link, id);
    return false;
  }
  let marked: boolean;
  try {
    marked = await setResult(link, id, { ready: true, width: clean.width, height: clean.height, bytes: clean.bytes });
  } catch (error) {
    // The row stays pending; do not leave its clean object behind.
    await removeQuietly(CLEAN, [row.storage_path]);
    throw error;
  }
  if (!marked) {
    // The row stopped being pending meanwhile (another confirm, the sweep, or
    // its ticket was deleted).
    await discardUnkeptClean(row.storage_path);
    return false;
  }
  await removeQuietly(INCOMING, [quarantine]);
  return true;
}

/** Waits (bounded) while the row is still pending. */
async function waitWhilePending(link: ActiveLink, id: string): Promise<void> {
  const until = Date.now() + CONCURRENT_WAIT_MS;
  while (Date.now() < until) {
    const { data, error } = await getSupabaseAdmin()
      .from("attachments")
      .select("status")
      .eq("id", id)
      .eq("link_id", link.linkId)
      .maybeSingle();
    if (error) throw new Error(`attachment lookup failed: ${error.code}`);
    if (data?.status !== "pending") return;
    await new Promise((resolve) => setTimeout(resolve, CONCURRENT_POLL_MS));
  }
}

/** Of `ids`, those that are ready, unattached rows of this link and ticket. */
async function readyUnattached(link: ActiveLink, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await getSupabaseAdmin()
    .from("attachments")
    .select("id")
    .in("id", ids)
    .eq("link_id", link.linkId)
    .eq("ticket_id", link.ticketId)
    .eq("status", "ready")
    .is("message_id", null);
  if (error) throw new Error(`attachment lookup failed: ${error.code}`);
  return new Set((data ?? []).map((r) => r.id as string));
}

/**
 * Checks the uploads `ids` (the route has checked 1–3 distinct UUIDs). An id
 * that is not a pending row of this link (another ticket's or link's, unknown,
 * rejected, attached) goes to `rejected` and is not touched. An id that ends
 * ready, unattached, on this link (checked here, or by a concurrent or earlier
 * confirm) goes to `ready`, so the page never calls a usable image refused.
 */
export async function confirmUploads(number: unknown, token: unknown, ids: string[]): Promise<ConfirmResult> {
  const link = await findActiveLink(number, token);
  if (!link) return { result: "not_found" };
  if (!(await hitConfirmLimit(link))) return { result: "rate_limited" };
  return { result: "ok", ...(await confirmForLink(link, ids)) };
}

/** The per-link confirm limit (10 per hour, key by link id), shared by the case page and intake. */
async function hitConfirmLimit(link: ActiveLink): Promise<boolean> {
  const { confirm } = CASE_LIMITS;
  return hitRateLimit(`case:confirm:${link.linkId}`, confirm.limit, confirm.windowSeconds);
}

/**
 * The checks of confirmUploads for a link already found and limited: every id
 * ends in `ready` or `rejected`, in request order, as described there.
 */
export async function confirmForLink(link: ActiveLink, ids: string[]): Promise<{ ready: string[]; rejected: string[] }> {
  const { data, error } = await getSupabaseAdmin()
    .from("attachments")
    .select("id, storage_path, created_at")
    .in("id", ids)
    .eq("link_id", link.linkId)
    .eq("ticket_id", link.ticketId)
    .eq("status", "pending");
  if (error) throw new Error(`attachment lookup failed: ${error.code}`);
  const pending = new Map((data ?? []).map((r) => [r.id as string, r as { storage_path: string; created_at: string }]));

  const checked = new Set<string>();
  for (const id of ids) {
    const row = pending.get(id);
    if (row && (await confirmOne(link, id, row))) checked.add(id);
  }
  // Re-read the ids not marked ready here: another confirm may have made them ready.
  const already = await readyUnattached(link, ids.filter((id) => !checked.has(id)));
  return {
    ready: ids.filter((id) => checked.has(id) || already.has(id)),
    rejected: ids.filter((id) => !checked.has(id) && !already.has(id)),
  };
}

/**
 * Images sent with a new case (contract §2.4): on the case's intake link
 * (found by the signed route), the per-link confirm limit, confirmForLink,
 * then the ready ids are attached to the case's first message
 * (attach_to_first_message). `ready` is every id now attached to that
 * message, including one attached by an earlier confirm (a site's retry gets
 * the same answer); every other id is `rejected`, including one attached to
 * any other message.
 */
export async function confirmIntakeUploads(link: ActiveLink, ids: string[]): Promise<ConfirmResult> {
  if (!(await hitConfirmLimit(link))) return { result: "rate_limited" };
  const checked = await confirmForLink(link, ids);
  if (checked.ready.length > 0) {
    const { error } = await getSupabaseAdmin().rpc("attach_to_first_message", {
      p_ticket_id: link.ticketId,
      p_link_id: link.linkId,
      p_ids: checked.ready,
    });
    if (error) throw new Error(`attach_to_first_message failed: ${error.code}`);
  }
  // Decided from the rows as they are now: an id is ready only when it is on
  // the first message. One that a case-page reply took between the check and
  // the attach is on that reply, so it is rejected, never reported ready.
  const attached = await onFirstMessage(link, ids);
  return {
    result: "ok",
    ready: ids.filter((id) => attached.has(id)),
    rejected: ids.filter((id) => !attached.has(id)),
  };
}

/** Of `ids`, those that are ready rows of this link and ticket attached to its first non-internal message. */
async function onFirstMessage(link: ActiveLink, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data: first, error: firstError } = await getSupabaseAdmin()
    .from("messages")
    .select("id")
    .eq("ticket_id", link.ticketId)
    .eq("internal", false)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (firstError) throw new Error(`attachment lookup failed: ${firstError.code}`);
  if (!first) return new Set();
  const { data, error } = await getSupabaseAdmin()
    .from("attachments")
    .select("id")
    .in("id", ids)
    .eq("link_id", link.linkId)
    .eq("ticket_id", link.ticketId)
    .eq("status", "ready")
    .eq("message_id", first.id as string);
  if (error) throw new Error(`attachment lookup failed: ${error.code}`);
  return new Set((data ?? []).map((r) => r.id as string));
}
