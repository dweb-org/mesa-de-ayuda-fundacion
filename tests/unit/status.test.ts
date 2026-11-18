import { describe, expect, it } from "vitest";
import {
  autoCloseDue,
  retentionDue,
  statusAfterRequesterReply,
  statusAfterStaffReply,
} from "@/server/status";

const DAY = 24 * 60 * 60 * 1000;
const SECOND = 1000;
const base = new Date("2026-01-10T12:00:00.000Z");
const at = (ms: number) => new Date(base.getTime() + ms);
const iso = base.toISOString();

function plusMonths(d: Date, months: number): Date {
  const out = new Date(d);
  out.setUTCMonth(out.getUTCMonth() + months);
  return out;
}

describe("statusAfterRequesterReply", () => {
  it("reopens a resolved ticket as waiting_on_staff", () => {
    expect(statusAfterRequesterReply("resolved")).toBe("waiting_on_staff");
  });

  it("refuses a reply to a closed ticket", () => {
    expect(statusAfterRequesterReply("closed")).toBe("refused");
  });

  it("puts every other status in waiting_on_staff", () => {
    for (const s of ["new", "waiting_on_staff", "waiting_on_requester"] as const) {
      expect(statusAfterRequesterReply(s)).toBe("waiting_on_staff");
    }
  });
});

describe("statusAfterStaffReply", () => {
  it("defaults to waiting_on_requester", () => {
    expect(statusAfterStaffReply("waiting_on_staff")).toBe("waiting_on_requester");
  });

  it("takes the status the owner chose", () => {
    expect(statusAfterStaffReply("waiting_on_staff", "resolved")).toBe("resolved");
  });
});

describe("autoCloseDue", () => {
  const resolved = { status: "resolved" as const, resolved_at: iso, last_activity_at: iso };

  it("is true 14 days and 1 second after resolved_at", () => {
    expect(autoCloseDue(resolved, at(14 * DAY + SECOND))).toBe(true);
  });

  it("is false 1 second before 14 days after resolved_at", () => {
    expect(autoCloseDue(resolved, at(14 * DAY - SECOND))).toBe(false);
  });

  it("is true 30 days and 1 second into waiting_on_requester", () => {
    const t = { status: "waiting_on_requester" as const, resolved_at: null, last_activity_at: iso };
    expect(autoCloseDue(t, at(30 * DAY + SECOND))).toBe(true);
    expect(autoCloseDue(t, at(30 * DAY - SECOND))).toBe(false);
  });

  it("never closes new or waiting_on_staff tickets, at any age", () => {
    for (const status of ["new", "waiting_on_staff"] as const) {
      const t = { status, resolved_at: null, last_activity_at: iso };
      expect(autoCloseDue(t, at(3650 * DAY))).toBe(false);
    }
  });

  it("does not close a closed ticket again", () => {
    const t = { status: "closed" as const, resolved_at: iso, last_activity_at: iso };
    expect(autoCloseDue(t, at(3650 * DAY))).toBe(false);
  });
});

describe("retentionDue", () => {
  it("is true 12 months and 1 second after closed_at", () => {
    const closed = plusMonths(base, -1);
    const t = { closed_at: closed.toISOString(), last_activity_at: closed.toISOString() };
    expect(retentionDue(t, new Date(plusMonths(closed, 12).getTime() + SECOND))).toBe(true);
    expect(retentionDue(t, new Date(plusMonths(closed, 12).getTime() - SECOND))).toBe(false);
  });

  it("is true 12 months and 1 second after last_activity_at when closed_at is null", () => {
    const t = { closed_at: null, last_activity_at: iso };
    expect(retentionDue(t, new Date(plusMonths(base, 12).getTime() + SECOND))).toBe(true);
    expect(retentionDue(t, new Date(plusMonths(base, 12).getTime() - SECOND))).toBe(false);
  });
});
