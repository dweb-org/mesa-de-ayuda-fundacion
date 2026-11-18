import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOGIN_LIMITS, loginLimitKeys } from "@/server/login-limit";

const SECRET = "k".repeat(40);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("login limit keys", () => {
  it("are the owner's limits: 5 failures per 15 min per email+IP, 60 per hour per email, 20 per 15 min per IP", () => {
    expect(LOGIN_LIMITS).toEqual({
      perEmailIp: { limit: 5, windowSeconds: 900 },
      perEmail: { limit: 60, windowSeconds: 3600 },
      perIp: { limit: 20, windowSeconds: 900 },
    });
  });

  it("use HMAC-SHA256 with the server secret, normalise the email, and hold no raw email or IP", () => {
    vi.stubEnv("LOGIN_LIMIT_SECRET", SECRET);
    const keys = loginLimitKeys(" Ana@Example.org ", "203.0.113.9");
    const hmac = (v: string) => createHmac("sha256", SECRET).update(v).digest("hex");
    expect(keys.email).toBe(`login:email:${hmac("email:ana@example.org")}`);
    expect(keys.ip).toBe(`login:ip:${hmac("ip:203.0.113.9")}`);
    expect(keys.emailIp).toBe(`login:emailip:${hmac("emailip:ana@example.org\n203.0.113.9")}`);
    for (const key of Object.values(keys)) {
      expect(key).not.toContain("@");
      expect(key).not.toContain("203.0.113");
    }
  });

  it("change with the secret (an unsalted hash cannot be recomputed from outside)", () => {
    vi.stubEnv("LOGIN_LIMIT_SECRET", SECRET);
    const a = loginLimitKeys("a@example.org", "1.2.3.4");
    vi.stubEnv("LOGIN_LIMIT_SECRET", "z".repeat(40));
    expect(loginLimitKeys("a@example.org", "1.2.3.4")).not.toEqual(a);
  });

  it("throw without a secret", () => {
    vi.stubEnv("LOGIN_LIMIT_SECRET", "");
    expect(() => loginLimitKeys("a@example.org", "1.2.3.4")).toThrow();
  });
});
