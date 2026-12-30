import { describe, expect, test } from "bun:test";

import { plannedCycles } from "../src/lib/cycle-plan";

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
