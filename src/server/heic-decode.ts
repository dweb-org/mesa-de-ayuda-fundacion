import "server-only";
// HEIC (HEVC) to raw RGBA pixels, on the server only (Global Constraints
// "HEIC decode", Verified facts #5 and #8). sharp's prebuilt libvips has no
// HEVC decoder, and HEIC parsing is kept out of native code on purpose: the
// decode runs in libheif-js (WebAssembly) inside one worker thread per image,
// and the worker is terminated after the time limit. The 256 MB
// maxOldGenerationSizeMb below bounds only the worker's V8 heap, not the
// decoder's WebAssembly memory (up to the bundle's 2 GB maximum) or the pixel
// buffers; the memory bound is the pixel cap plus libheif's own limits. Capping
// it is a prerequisite for HEIC_ENABLED (DEP-libheif-js.json).
// Every failure (no primary image, too many pixels, a failed display, a
// worker error or exit, the timeout) is ImageRejectedError("decode").
import { Worker } from "node:worker_threads";
import { ATTACHMENT_RULES } from "@/lib/attachment-rules";
import { ImageRejectedError } from "./image-rejected";

export const HEIC_DECODE_TIMEOUT_MS = 10_000;

type WorkerReply = { ok: true; width: number; height: number; rgba: ArrayBuffer } | { ok: false };

export function decodeHeic(
  bytes: Uint8Array,
  { timeoutMs = HEIC_DECODE_TIMEOUT_MS, maxPixels = ATTACHMENT_RULES.maxPixels }: { timeoutMs?: number; maxPixels?: number } = {},
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let worker: Worker;
    const finish = (outcome: { width: number; height: number; rgba: Uint8Array } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker?.terminate();
      if (outcome) resolve(outcome);
      else reject(new ImageRejectedError("decode"));
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      worker = new Worker(new URL("./heic-worker.ts", import.meta.url), {
        workerData: { bytes, maxPixels },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
        stdout: true,
        stderr: true,
      });
    } catch {
      finish(null);
      return;
    }
    // The worker's output is never forwarded to the logs (rule 7).
    worker.stdout.resume();
    worker.stderr.resume();
    worker.on("message", (reply: WorkerReply) => {
      if (!reply.ok || reply.width * reply.height * 4 !== reply.rgba.byteLength) return finish(null);
      finish({ width: reply.width, height: reply.height, rgba: new Uint8Array(reply.rgba) });
    });
    worker.on("error", () => finish(null));
    worker.on("exit", () => finish(null));
  });
}
