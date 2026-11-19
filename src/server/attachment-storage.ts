import "server-only";
// Supabase Storage for photo attachments, with the service role only. Both
// buckets are private and have no storage policies (migration 20261118000014):
// the browser uploads to the quarantine bucket through a one-time signed upload
// URL, and only the server reads, writes or deletes objects. Errors name the
// HTTP status only (`attachment storage failed: <status>`); never a path's
// owner data or a token (rule 7).
import { getSupabaseAdmin } from "./supabase-admin";

export const INCOMING = "attachments-incoming";
export const CLEAN = "attachments";

/** A signed view URL lasts 60 seconds (Global Constraints "Timers"). */
const VIEW_URL_SECONDS = 60;

const storage = () => getSupabaseAdmin().storage;

/** The fields of storage-js's StorageError (and StorageApiError) read here. */
type StorageFailure = { status?: unknown; statusCode?: unknown; code?: unknown };

function storageFailed(error: StorageFailure | null): Error {
  const status = error?.status;
  return new Error(`attachment storage failed: ${typeof status === "number" ? status : "unknown"}`);
}

function isMissing(error: StorageFailure): boolean {
  return error.status === 404 || error.statusCode === "404" || error.code === "NoSuchKey";
}

/** The quarantine object of one upload: `<ticket_id>/<attachment id>`, no file name. */
export function incomingPath(ticketId: string, id: string): string {
  return `${ticketId}/${id}`;
}

/** A one-time signed upload URL into the quarantine bucket (valid 2 hours; storage-js has no expiry option). */
export async function createUploadUrl(path: string): Promise<string> {
  const { data, error } = await storage().from(INCOMING).createSignedUploadUrl(path, { upsert: false });
  if (error || !data) throw storageFailed(error);
  return data.signedUrl;
}

/** The quarantine object's bytes, or null when it is missing. */
export async function downloadIncoming(path: string): Promise<Uint8Array | null> {
  const { data, error } = await storage().from(INCOMING).download(path);
  if (error) {
    if (isMissing(error)) return null;
    throw storageFailed(error);
  }
  return new Uint8Array(await data.arrayBuffer());
}

function isDuplicate(error: StorageFailure): boolean {
  return error.status === 409 || error.statusCode === "409" || error.code === "Duplicate";
}

/**
 * Stores the re-encoded WebP in the clean bucket; never overwrites. "exists"
 * when an object is already at the path (a concurrent confirm stored it first).
 */
export async function putClean(path: string, webp: Buffer): Promise<"stored" | "exists"> {
  const { error } = await storage()
    .from(CLEAN)
    .upload(path, webp, { contentType: "image/webp", upsert: false, cacheControl: "60" });
  if (!error) return "stored";
  if (isDuplicate(error)) return "exists";
  throw storageFailed(error);
}

export async function removeObjects(bucket: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const { error } = await storage().from(bucket).remove(paths);
  if (error) throw storageFailed(error);
}

/** 60-second signed view URLs of clean objects, by path. Paths Storage cannot sign are left out. */
export async function signedViewUrls(paths: string[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (paths.length === 0) return urls;
  const { data, error } = await storage().from(CLEAN).createSignedUrls(paths, VIEW_URL_SECONDS);
  if (error || !data) throw storageFailed(error);
  for (const item of data) {
    if (item.path && item.signedUrl && !item.error) urls.set(item.path, item.signedUrl);
  }
  return urls;
}
