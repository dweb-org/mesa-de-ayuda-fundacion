import "server-only";
// Staff session limits (spec §5.5, ADR-0003, TASK-020): a session ends after
// 30 minutes without activity and 12 hours after login, whichever comes first.
// When the session reaches aal2, the server sets the httpOnly cookie
// staff_session_limit holding the user id, the login time and the time of
// last activity (Unix seconds), signed with HMAC-SHA256 under
// SESSION_LIMIT_SECRET. The MAC input is `session-limit:` + payload, so it is
// domain separated from every other HMAC of the app. The proxy and staff
// actions re-sign it with a new last-activity time; staffCaller() and the
// staff pages refuse a session whose cookie is missing, altered, for another
// user, idle or too old. Pure functions here: no cookies() call, so the proxy
// can use them too. Nothing here is logged.
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { sessionLimitSecret } from "./env";

export const SESSION_COOKIE = "staff_session_limit";
export const SESSION_LIMITS = { idleSeconds: 1800, maxSeconds: 43200 } as const;

/** Clock skew tolerated for a last-activity time in the future (seconds). */
const FUTURE_SKEW_SECONDS = 60;

/** The cookie's attributes (spec §5.5): it lives at most as long as the absolute limit. */
export const SESSION_COOKIE_ATTRIBUTES = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: SESSION_LIMITS.maxSeconds,
} as const;

export type SessionLimit = { userId: string; loginAt: number; lastAt: number };
export type SessionLimitCheck = { ok: true; loginAt: number } | { ok: false; reason: "missing" | "bad" | "idle" | "max" };

const Payload = z.object({ u: z.uuid(), l: z.number().int().nonnegative(), a: z.number().int().nonnegative() });

const mac = (secret: string, payload: string) => createHmac("sha256", secret).update(`session-limit:${payload}`).digest("hex");

/** Unix seconds now. */
export const nowSeconds = (nowMs: number = Date.now()) => Math.floor(nowMs / 1000);

/** The cookie value. Throws without SESSION_LIMIT_SECRET. */
export function signSessionLimit(v: SessionLimit): string {
  const payload = Buffer.from(JSON.stringify({ u: v.userId, l: v.loginAt, a: v.lastAt })).toString("base64url");
  return `${payload}.${mac(sessionLimitSecret(), payload)}`;
}

/**
 * Checks a cookie value for this user at `now` (Unix seconds). Never throws:
 * a missing secret, a bad MAC, a value for another user or an unreadable
 * payload are all "bad".
 */
export function readSessionLimit(raw: string | undefined, userId: string, now: number): SessionLimitCheck {
  if (!raw) return { ok: false, reason: "missing" };
  const parts = raw.split(".");
  if (parts.length !== 2 || !/^[0-9a-f]{64}$/.test(parts[1])) return { ok: false, reason: "bad" };
  const [payload, given] = parts;
  let expected: Buffer;
  try {
    expected = Buffer.from(mac(sessionLimitSecret(), payload), "hex");
  } catch {
    return { ok: false, reason: "bad" };
  }
  if (!timingSafeEqual(expected, Buffer.from(given, "hex"))) return { ok: false, reason: "bad" };
  let value: z.infer<typeof Payload>;
  try {
    const result = Payload.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    if (!result.success) return { ok: false, reason: "bad" };
    value = result.data;
  } catch {
    return { ok: false, reason: "bad" };
  }
  if (value.u !== userId || value.a < value.l || value.a > now + FUTURE_SKEW_SECONDS) return { ok: false, reason: "bad" };
  if (now - value.l > SESSION_LIMITS.maxSeconds) return { ok: false, reason: "max" };
  if (now - value.a > SESSION_LIMITS.idleSeconds) return { ok: false, reason: "idle" };
  return { ok: true, loginAt: value.l };
}
