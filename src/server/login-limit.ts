import "server-only";
// Staff login limits (threat model §4). They run before Supabase Auth sees the
// password, because Supabase's own per-IP limit sees only the server's IP when
// the login goes through this app. Keys hold SHA-256 hashes, never the raw
// email or IP.
import { createHash } from "node:crypto";

export const LOGIN_LIMITS = {
  perEmail: { limit: 5, windowSeconds: 900 },
  perIp: { limit: 20, windowSeconds: 900 },
} as const;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * The client's IP as Vercel reports it: `x-real-ip`, else the first entry of
 * `x-forwarded-for` (Vercel sets both and overwrites what the client sent).
 * "unknown" when neither is present (local runs), so those share one bucket.
 */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 64);
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded ? forwarded.slice(0, 64) : "unknown";
}

/** The rate-limit keys for one attempt: the email is trimmed and lowercased before hashing. */
export function loginLimitKeys(email: string, ip: string): { email: string; ip: string } {
  return {
    email: `login:email:${sha256(email.trim().toLowerCase())}`,
    ip: `login:ip:${sha256(ip)}`,
  };
}
