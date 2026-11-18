import "server-only";
// Server-side Cloudflare Turnstile check for the case page's reply box. A
// missing secret, a missing token, an error or a timeout all refuse: the reply
// is never stored without a passed check. The token is never logged.
import { turnstileSecret } from "./env";

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_TIMEOUT_MS = 5_000;
/** Cloudflare's documented maximum token length. */
const MAX_TOKEN = 2048;

export async function verifyTurnstile(
  token: unknown,
  { timeoutMs = TURNSTILE_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<boolean> {
  const secret = turnstileSecret();
  if (!secret) {
    console.error("turnstile: TURNSTILE_SECRET is not set; replies are refused");
    return false;
  }
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN) return false;
  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error(`turnstile: siteverify answered ${res.status}`);
      return false;
    }
    const data = (await res.json()) as { success?: unknown };
    return data.success === true;
  } catch {
    console.error("turnstile: siteverify failed or timed out");
    return false;
  }
}
