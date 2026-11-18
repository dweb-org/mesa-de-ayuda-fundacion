import { describe, expect, it } from "vitest";
import { hashToken, newCaseToken } from "@/server/tokens";

describe("case tokens", () => {
  it("is 43 base64url characters (32 random bytes)", () => {
    const { token } = newCaseToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("stores the SHA-256 hex of the token", () => {
    const { token, hash } = newCaseToken();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).toBe(hash);
  });

  it("differs on every call", () => {
    expect(newCaseToken().token).not.toBe(newCaseToken().token);
  });
});
