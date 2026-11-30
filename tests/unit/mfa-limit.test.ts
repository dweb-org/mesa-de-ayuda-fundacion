// Two-factor code limit keys and the signed login_pending cookie (TASK-019,
// spec §5.5). Pure functions: no network, no database.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOGIN_PENDING_MAX_AGE_SECONDS,
  MFA_LIMIT,
  MFA_USED_WINDOW_SECONDS,
  mfaKey,
  mfaUsedKey,
  readLoginPending,
  signLoginPending,
} from "@/server/mfa-limit";

const SECRET = "k".repeat(40);
const USER = "6a1c2a8e-7f0b-4a51-9a63-1d0f3b0c9e21";
const KEYS = { emailIp: `login:emailip:${"a".repeat(64)}`, email: `login:email:${"b".repeat(64)}` };

beforeEach(() => {
  vi.stubEnv("LOGIN_LIMIT_SECRET", SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mfaKey", () => {
  it("is 5 failed codes per 15 minutes", () => {
    expect(MFA_LIMIT).toEqual({ limit: 5, windowSeconds: 900 });
  });

  it("is login:mfa: plus an HMAC-SHA256 of the user id under LOGIN_LIMIT_SECRET", () => {
    const hmac = createHmac("sha256", SECRET).update(`mfa:${USER}`).digest("hex");
    expect(mfaKey(USER)).toBe(`login:mfa:${hmac}`);
    expect(mfaKey(USER)).not.toContain(USER);
  });

  it("changes with the secret and throws without one", () => {
    const a = mfaKey(USER);
    vi.stubEnv("LOGIN_LIMIT_SECRET", "z".repeat(40));
    expect(mfaKey(USER)).not.toBe(a);
    vi.stubEnv("LOGIN_LIMIT_SECRET", "");
    expect(() => mfaKey(USER)).toThrow();
  });
});

describe("mfaUsedKey (single-use codes)", () => {
  it("is login:mfa-used: plus an HMAC-SHA256 of the domain-separated user id and code, kept 90 s", () => {
    expect(MFA_USED_WINDOW_SECONDS).toBe(90);
    const hmac = createHmac("sha256", SECRET).update(`mfa-used:${USER}|123456`).digest("hex");
    expect(mfaUsedKey(USER, "123456")).toBe(`login:mfa-used:${hmac}`);
    expect(mfaUsedKey(USER, "123456")).not.toContain("123456");
    expect(mfaUsedKey(USER, "123456")).not.toContain(USER);
  });

  it("differs per code, per user, from the failure key, and with the secret", () => {
    const a = mfaUsedKey(USER, "123456");
    expect(mfaUsedKey(USER, "123457")).not.toBe(a);
    expect(mfaUsedKey("0b8f2c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", "123456")).not.toBe(a);
    expect(a.slice("login:mfa-used:".length)).not.toBe(mfaKey(USER).slice("login:mfa:".length));
    vi.stubEnv("LOGIN_LIMIT_SECRET", "z".repeat(40));
    expect(mfaUsedKey(USER, "123456")).not.toBe(a);
  });
});

describe("login_pending", () => {
  const now = 1_800_000_000_000;

  it("round-trips the user and the reserved keys within 10 minutes", () => {
    expect(LOGIN_PENDING_MAX_AGE_SECONDS).toBe(600);
    const value = signLoginPending({ userId: USER, keys: KEYS }, now);
    expect(value).not.toContain("@");
    expect(readLoginPending(value, now + 599_000)).toEqual({ userId: USER, keys: KEYS });
  });

  it("is refused after 10 minutes", () => {
    const value = signLoginPending({ userId: USER, keys: KEYS }, now);
    expect(readLoginPending(value, now + 601_000)).toBeNull();
  });

  it("is refused when altered, signed under another secret, or malformed", () => {
    const value = signLoginPending({ userId: USER, keys: KEYS }, now);
    const [payload, mac] = value.split(".");
    const other = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), u: "x" }),
    ).toString("base64url");
    expect(readLoginPending(`${other}.${mac}`, now)).toBeNull();
    expect(readLoginPending(`${payload}.${"0".repeat(64)}`, now)).toBeNull();
    expect(readLoginPending("", now)).toBeNull();
    expect(readLoginPending(undefined, now)).toBeNull();
    expect(readLoginPending("a.b.c", now)).toBeNull();
    vi.stubEnv("LOGIN_LIMIT_SECRET", "z".repeat(40));
    expect(readLoginPending(value, now)).toBeNull();
  });

  it("refuses keys that are not login failure keys", () => {
    const value = signLoginPending({ userId: USER, keys: { emailIp: "intake:x", email: KEYS.email } }, now);
    expect(readLoginPending(value, now)).toBeNull();
  });

  it("returns null without a secret instead of throwing", () => {
    const value = signLoginPending({ userId: USER, keys: KEYS }, now);
    vi.stubEnv("LOGIN_LIMIT_SECRET", "");
    expect(readLoginPending(value, now)).toBeNull();
  });
});
