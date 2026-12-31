import { describe, expect, test } from "bun:test";

import {
  addDays,
  addDaysInZone,
  dayInZone,
  isTimeZone,
  midnightInZone,
  nextMidnightInZone,
} from "../src/time-zone";

const at = (iso: string) => new Date(iso);

describe("days in a time zone", () => {
  test("knows real zones and refuses made-up ones", () => {
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
  });

  test("the day an instant falls on depends on the zone", () => {
    const instant = at("2027-01-06T20:00:00Z");
    expect(dayInZone(instant, "UTC")).toBe("2027-01-06");
    expect(dayInZone(instant, "Asia/Kolkata")).toBe("2027-01-07");
    expect(dayInZone(instant, "America/Los_Angeles")).toBe("2027-01-06");
  });

  test("midnight in a zone, half-hour offsets included", () => {
    expect(midnightInZone("2027-01-07", "UTC").toISOString()).toBe(
      "2027-01-07T00:00:00.000Z"
    );
    expect(midnightInZone("2027-01-07", "Asia/Kolkata").toISOString()).toBe(
      "2027-01-06T18:30:00.000Z"
    );
    expect(midnightInZone("2027-01-07", "America/New_York").toISOString()).toBe(
      "2027-01-07T05:00:00.000Z"
    );
  });

  test("across a daylight-saving change, midnight keeps the new offset", () => {
    // New York moves its clocks forward on 14 March 2027.
    expect(midnightInZone("2027-03-15", "America/New_York").toISOString()).toBe(
      "2027-03-15T04:00:00.000Z"
    );
  });

  test("the next midnight is tomorrow's start in the zone", () => {
    const now = at("2027-01-06T20:00:00Z");
    expect(nextMidnightInZone(now, "UTC").toISOString()).toBe(
      "2027-01-07T00:00:00.000Z"
    );
    // Already 7 January in India, so the next midnight starts the 8th.
    expect(nextMidnightInZone(now, "Asia/Kolkata").toISOString()).toBe(
      "2027-01-07T18:30:00.000Z"
    );
  });

  test("adds days across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2027-01-10", -14)).toBe("2026-12-27");
  });

  test("whole weeks later keep midnight across daylight saving", () => {
    const start = midnightInZone("2027-03-08", "America/New_York");
    expect(addDaysInZone(start, 14, "America/New_York").toISOString()).toBe(
      midnightInZone("2027-03-22", "America/New_York").toISOString()
    );
    const india = midnightInZone("2027-03-08", "Asia/Kolkata");
    expect(
      addDaysInZone(india, 7, "Asia/Kolkata").getTime() - india.getTime()
    ).toBe(7 * 24 * 60 * 60 * 1000);
  });
});
