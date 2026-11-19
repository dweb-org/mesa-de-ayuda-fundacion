import "server-only";
// Why an uploaded image was refused. The reason is what the event
// `attachment_rejected` records; never a file name, bytes or a message.
// Kept apart from image-check.ts so heic-decode.ts can throw it without an import cycle.
export type RejectReason = "type" | "size" | "decode";

export class ImageRejectedError extends Error {
  readonly reason: RejectReason;
  constructor(reason: RejectReason) {
    super(`image rejected: ${reason}`);
    this.name = "ImageRejectedError";
    this.reason = reason;
  }
}
