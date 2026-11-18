import "server-only";
// Staff login limits (threat model §4). They are checked before Supabase Auth
// sees the password, because Supabase's own per-IP limit sees only the server's
// IP when the login goes through this app.
//   - perEmailIp: failed sign-ins for one email from one IP (tight; a lockout
//     here cannot be caused from another IP).
//   - perEmail: failed sign-ins for one email from anywhere (loose cap).
//   - perIp: every attempt from one IP.
// Only failures count towards the first two; a success never does. Keys hold
// HMAC-SHA256 values under a server secret, never the raw email or IP.
import { createHmac } from "node:crypto";
import { loginLimitSecret } from "./env";

export const LOGIN_LIMITS = {
  perEmailIp: { limit: 5, windowSeconds: 900 },
  perEmail: { limit: 60, windowSeconds: 3600 },
  perIp: { limit: 20, windowSeconds: 900 },
} as const;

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

/**
 * The rate-limit keys for one attempt: the email is trimmed and lowercased
 * before the HMAC. Throws when LOGIN_LIMIT_SECRET is not configured.
 */
export function loginLimitKeys(email: string, ip: string): { email: string; ip: string; emailIp: string } {
  const secret = loginLimitSecret();
  const hmac = (value: string) => createHmac("sha256", secret).update(value).digest("hex");
  const mail = email.trim().toLowerCase();
  return {
    email: `login:email:${hmac(`email:${mail}`)}`,
    ip: `login:ip:${hmac(`ip:${ip}`)}`,
    emailIp: `login:emailip:${hmac(`emailip:${mail}\n${ip}`)}`,
  };
}
