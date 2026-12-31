import { describe, expect, test } from "bun:test";

import { earliestCycleDay, plannedCycles } from "../src/lib/cycle-plan";

const day = (value: string) => new Date(`${value}T00:00:00Z`);

describe("planned cycles", () => {
  test("run back to back from the first day", () => {
    expect(plannedCycles(day("2027-01-04"), 2, 2, "UTC")).toEqual([
      { startsAt: day("2027-01-04"), endsAt: day("2027-01-18") },
      { startsAt: day("2027-01-18"), endsAt: day("2027-02-01") },
      { startsAt: day("2027-02-01"), endsAt: day("2027-02-15") },
    ]);
  });

  test("planning none ahead still makes the first one", () => {
    expect(plannedCycles(day("2027-01-04"), 1, 0, "UTC")).toHaveLength(1);
  });
});

describe("the earliest day a cycle can start", () => {
  test("is tomorrow on the team's clock, whatever the time today", () => {
    expect(earliestCycleDay("UTC", new Date("2027-01-06T00:00:00Z"))).toBe(
      "2027-01-07"
    );
    expect(earliestCycleDay("UTC", new Date("2027-01-06T23:59:00Z"))).toBe(
      "2027-01-07"
    );
  });

  test("depends on the team's time zone, not the browser's", () => {
    // 20:00 UTC on the 6th is already the 7th in India.
    const now = new Date("2027-01-06T20:00:00Z");
    expect(earliestCycleDay("Asia/Kolkata", now)).toBe("2027-01-08");
    expect(earliestCycleDay("America/Los_Angeles", now)).toBe("2027-01-07");
  });

  test("rolls over months and years", () => {
    expect(earliestCycleDay("UTC", new Date("2026-12-31T10:40:00Z"))).toBe(
      "2027-01-01"
    );
    expect(earliestCycleDay("UTC", new Date("2027-02-28T09:00:00Z"))).toBe(
      "2027-03-01"
    );
  });
});

describe("planned cycles in a time zone with daylight saving", () => {
  test("change over at midnight before and after the clocks move", () => {
    const zone = "America/New_York";
    const [first, second] = plannedCycles(
      new Date("2027-03-01T05:00:00Z"),
      2,
      1,
      zone
    );
    expect(first?.endsAt.toISOString()).toBe("2027-03-15T04:00:00.000Z");
    expect(second?.startsAt.toISOString()).toBe("2027-03-15T04:00:00.000Z");
  });
});
