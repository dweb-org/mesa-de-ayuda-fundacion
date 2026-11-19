// Limits and accepted types for photo attachments (addendum §5.2, owner-approved
// 2026-11-18). Shared by the server check and the case page's picker; the
// server trusts only the bytes, never a declared type or a file name.
// HEIC is accepted only while HEIC_ENABLED is on (server flag); the picker is
// told by the server whether to offer it.
export const ATTACHMENT_RULES = {
  perMessage: 3,
  perTicket: 20,
  maxBytes: 8_388_608,
  maxSide: 2000,
  maxPixels: 50_000_000,
  types: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"],
  // Some browsers give iPhone files an empty type; the picker also accepts these extensions.
  extensions: [".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"],
} as const;
