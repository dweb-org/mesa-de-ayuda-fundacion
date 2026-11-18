import { describe, expect, it } from "vitest";
import { formatAge } from "@/lib/format";

describe("formatAge", () => {
  const now = new Date("2026-03-10T12:00:00Z");
  it("shows days, hours or minutes", () => {
    expect(formatAge("2026-03-07T11:00:00Z", now)).toBe("3 d");
    expect(formatAge("2026-03-10T07:00:00Z", now)).toBe("5 h");
    expect(formatAge("2026-03-10T11:48:00Z", now)).toBe("12 min");
    expect(formatAge("2026-03-10T12:05:00Z", now)).toBe("0 min");
  });
});
