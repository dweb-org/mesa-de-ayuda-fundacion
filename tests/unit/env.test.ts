import { afterEach, describe, expect, it, vi } from "vitest";
import { mailSendBudgetMs } from "@/server/env";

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
