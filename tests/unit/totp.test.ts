import { describe, expect, it } from "vitest";
import { totpCode } from "../helpers/totp";

// RFC 6238 appendix B, SHA-1: ASCII "12345678901234567890" in base32, last 6 digits.
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("totpCode (test helper)", () => {
  it("matches the RFC 6238 SHA-1 vectors", () => {
    expect(totpCode(SECRET, 59)).toBe("287082");
    expect(totpCode(SECRET, 1111111109)).toBe("081804");
    expect(totpCode(SECRET, 1111111111)).toBe("050471");
    expect(totpCode(SECRET, 2000000000)).toBe("279037");
  });

  it("is the same within a 30-second step and padded to 6 digits", () => {
    expect(totpCode(SECRET, 60)).toBe(totpCode(SECRET, 89));
    expect(totpCode(SECRET, 1111111109)).toMatch(/^\d{6}$/);
  });

  it("refuses a secret that is not base32", () => {
    expect(() => totpCode("not-base32!", 59)).toThrow();
  });
});
