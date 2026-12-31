import { describe, expect, test } from "bun:test";

import { earliestCycleDay, plannedCycles } from "../src/lib/cycle-plan";

const day = (value: string) => new Date(`${value}T00:00:00Z`);

describe("planned cycles", () => {
  test("run back to back from the first day", () => {
    expect(plannedCycles(day("2027-01-04"), 2, 2)).toEqual([
      { startsAt: day("2027-01-04"), endsAt: day("2027-01-18") },
      { startsAt: day("2027-01-18"), endsAt: day("2027-02-01") },
      { startsAt: day("2027-02-01"), endsAt: day("2027-02-15") },
    ]);
  });

  test("planning none ahead still makes the first one", () => {
    expect(plannedCycles(day("2027-01-04"), 1, 0)).toHaveLength(1);
  });
});

describe("the earliest day a cycle can start", () => {
  test("is tomorrow, whatever the time today", () => {
    expect(earliestCycleDay(new Date(2027, 0, 6, 0, 0))).toBe("2027-01-07");
    expect(earliestCycleDay(new Date(2027, 0, 6, 23, 59))).toBe("2027-01-07");
  });

  test("rolls over months and years", () => {
    expect(earliestCycleDay(new Date(2026, 11, 31, 10, 40))).toBe("2027-01-01");
    expect(earliestCycleDay(new Date(2027, 1, 28, 9, 0))).toBe("2027-03-01");
  });
});
