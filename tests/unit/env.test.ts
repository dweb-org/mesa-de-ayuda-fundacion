import { afterEach, describe, expect, it, vi } from "vitest";
import { loginLimitSecret, mailSendBudgetMs } from "@/server/env";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mailSendBudgetMs (MAIL_SEND_BUDGET_MS)", () => {
  it("defaults to 15000 ms", () => {
    vi.stubEnv("MAIL_SEND_BUDGET_MS", "");
    expect(mailSendBudgetMs()).toBe(15_000);
  });

  it("takes a smaller value as given", () => {
    vi.stubEnv("MAIL_SEND_BUDGET_MS", "200");
    expect(mailSendBudgetMs()).toBe(200);
  });

  it("caps a larger value at 15000 ms, so no request or after-callback waits longer on one email", () => {
    vi.stubEnv("MAIL_SEND_BUDGET_MS", "600000");
    expect(mailSendBudgetMs()).toBe(15_000);
  });

  it("rejects a value that is not a positive whole number", () => {
    for (const bad of ["abc", "-1", "1.5"]) {
      vi.stubEnv("MAIL_SEND_BUDGET_MS", bad);
      expect(() => mailSendBudgetMs()).toThrow();
    }
  });
});

describe("loginLimitSecret (LOGIN_LIMIT_SECRET)", () => {
  it("returns a configured secret of at least 32 characters", () => {
    vi.stubEnv("LOGIN_LIMIT_SECRET", "s".repeat(32));
    expect(loginLimitSecret()).toBe("s".repeat(32));
  });

  it("throws when it is missing, empty or short (login then fails closed)", () => {
    for (const bad of ["", "corto"]) {
      vi.stubEnv("LOGIN_LIMIT_SECRET", bad);
      expect(() => loginLimitSecret()).toThrow();
    }
    vi.unstubAllEnvs();
    delete process.env.LOGIN_LIMIT_SECRET;
    expect(() => loginLimitSecret()).toThrow();
  });
});
