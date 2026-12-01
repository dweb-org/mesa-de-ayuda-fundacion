// The signed staff session-limit cookie (TASK-020, spec §5.5): 30 minutes
// idle, 12 hours absolute. Pure functions: no network, no database.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSessionLimit, SESSION_COOKIE, SESSION_LIMITS, signSessionLimit } from "@/server/session-limit";

const SECRET = "s".repeat(40);
const USER = "6a1c2a8e-7f0b-4a51-9a63-1d0f3b0c9e21";
const OTHER = "0b8f4d2e-1c3a-4e5f-8a9b-7c6d5e4f3a2b";
const NOW = 1_800_000_000;

beforeEach(() => {
  vi.stubEnv("SESSION_LIMIT_SECRET", SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** A value with a valid MAC over any payload text (to test payload parsing). */
function macOver(payload: string): string {
  return `${payload}.${createHmac("sha256", SECRET).update(`session-limit:${payload}`).digest("hex")}`;
}

describe("session limits", () => {
  it("are 30 minutes idle and 12 hours absolute, in the staff_session_limit cookie", () => {
    expect(SESSION_LIMITS).toEqual({ idleSeconds: 1800, maxSeconds: 43200 });
    expect(SESSION_COOKIE).toBe("staff_session_limit");
  });
});

describe("readSessionLimit", () => {
  it("accepts a fresh value and returns its login time", () => {
    const value = signSessionLimit({ userId: USER, loginAt: NOW - 60, lastAt: NOW - 10 });
    expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: true, loginAt: NOW - 60 });
  });

  it("accepts the last second of both limits", () => {
    const value = signSessionLimit({ userId: USER, loginAt: NOW - 43200, lastAt: NOW - 1800 });
    expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: true, loginAt: NOW - 43200 });
  });

  it("is idle when the last activity was 1801 s ago", () => {
    const value = signSessionLimit({ userId: USER, loginAt: NOW - 3600, lastAt: NOW - 1801 });
    expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: false, reason: "idle" });
  });

  it("is over the maximum 43201 s after login, even with recent activity", () => {
    const value = signSessionLimit({ userId: USER, loginAt: NOW - 43201, lastAt: NOW - 5 });
    expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: false, reason: "max" });
  });

  it("refuses a value with one character changed", () => {
    const value = signSessionLimit({ userId: USER, loginAt: NOW - 60, lastAt: NOW - 10 });
    for (const i of [0, Math.floor(value.length / 2), value.length - 1]) {
      const swapped = value[i] === "a" ? "b" : "a";
      const altered = value.slice(0, i) + swapped + value.slice(i + 1);
      expect(readSessionLimit(altered, USER, NOW)).toEqual({ ok: false, reason: "bad" });
    }
  });

  it("refuses a value signed for another user", () => {
    const value = signSessionLimit({ userId: OTHER, loginAt: NOW - 60, lastAt: NOW - 10 });
    expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: false, reason: "bad" });
  });

  it("refuses a value signed under another secret", () => {
    const value = signSessionLimit({ userId: USER, loginAt: NOW - 60, lastAt: NOW - 10 });
    vi.stubEnv("SESSION_LIMIT_SECRET", "t".repeat(40));
    expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: false, reason: "bad" });
  });

  it("is missing without a value", () => {
    expect(readSessionLimit(undefined, USER, NOW)).toEqual({ ok: false, reason: "missing" });
    expect(readSessionLimit("", USER, NOW)).toEqual({ ok: false, reason: "missing" });
  });

  it("refuses malformed values without throwing", () => {
    const bad = [
      "x",
      "a.b.c",
      `payload.${"z".repeat(64)}`,
      `payload.${"a".repeat(63)}`,
      macOver("%%%not-base64%%%"),
      macOver(Buffer.from("not json").toString("base64url")),
      macOver(Buffer.from(JSON.stringify({ u: USER })).toString("base64url")),
      macOver(Buffer.from(JSON.stringify({ u: USER, l: "1", a: NOW })).toString("base64url")),
      macOver(Buffer.from(JSON.stringify({ u: "no-uuid", l: NOW, a: NOW })).toString("base64url")),
      // Last activity before login, or in the future.
      macOver(Buffer.from(JSON.stringify({ u: USER, l: NOW - 10, a: NOW - 20 })).toString("base64url")),
      macOver(Buffer.from(JSON.stringify({ u: USER, l: NOW, a: NOW + 3600 })).toString("base64url")),
    ];
    for (const value of bad) expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: false, reason: "bad" });
  });

  it("does not accept a login_pending-style MAC (domain separated)", () => {
    const payload = Buffer.from(JSON.stringify({ u: USER, l: NOW - 60, a: NOW - 10 })).toString("base64url");
    const other = `${payload}.${createHmac("sha256", SECRET).update(`pending:${payload}`).digest("hex")}`;
    expect(readSessionLimit(other, USER, NOW)).toEqual({ ok: false, reason: "bad" });
    expect(readSessionLimit(macOver(payload), USER, NOW)).toEqual({ ok: true, loginAt: NOW - 60 });
  });

  it("refuses everything when the secret is missing or short, without throwing", () => {
    const value = signSessionLimit({ userId: USER, loginAt: NOW - 60, lastAt: NOW - 10 });
    vi.stubEnv("SESSION_LIMIT_SECRET", "short");
    expect(readSessionLimit(value, USER, NOW)).toEqual({ ok: false, reason: "bad" });
    expect(() => signSessionLimit({ userId: USER, loginAt: NOW, lastAt: NOW })).toThrow();
  });
});
