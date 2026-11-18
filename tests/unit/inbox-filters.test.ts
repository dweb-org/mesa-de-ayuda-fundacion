import { describe, expect, it } from "vitest";
import { InboxFilters } from "@/server/staff-queries";

describe("InboxFilters", () => {
  it("reads known filters and the page", () => {
    expect(InboxFilters.parse({ status: "resolved", source: "voluntariado", kind: "manager", q: " SOP-0001 ", page: "3" })).toEqual({
      status: "resolved",
      source: "voluntariado",
      kind: "manager",
      q: "SOP-0001",
      page: 3,
    });
  });

  it("treats unknown values, 'all' and a bad page as no filter and page 1", () => {
    expect(InboxFilters.parse({ status: "all", source: "x", kind: ["volunteer", "manager"], page: "-2" })).toEqual({
      status: undefined,
      source: undefined,
      kind: "volunteer",
      q: undefined,
      page: 1,
    });
    expect(InboxFilters.parse({ q: "x".repeat(151), page: "abc" })).toMatchObject({ q: undefined, page: 1 });
    expect(InboxFilters.parse({})).toMatchObject({ page: 1 });
  });
});
