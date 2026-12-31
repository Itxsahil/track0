import { describe, expect, test } from "bun:test";

import {
  currentZoneName,
  listTimeZones,
  matchesTimeZone,
  timeZoneOption,
} from "../src/lib/time-zones";

const winter = new Date("2027-01-15T12:00:00Z");

describe("time zones for the picker", () => {
  test("old names show under today's name", () => {
    expect(currentZoneName("Asia/Calcutta")).toBe("Asia/Kolkata");
    expect(currentZoneName("Europe/Kiev")).toBe("Europe/Kyiv");
    expect(currentZoneName("Asia/Tokyo")).toBe("Asia/Tokyo");
  });

  test("each zone has its city, region and current offset", () => {
    expect(timeZoneOption("Asia/Calcutta", winter)).toEqual({
      id: "Asia/Kolkata",
      city: "Kolkata",
      region: "Asia",
      offsetMinutes: 330,
      offset: "UTC+05:30",
    });
    expect(timeZoneOption("America/New_York", winter).offset).toBe("UTC−05:00");
    expect(timeZoneOption("UTC", winter)).toMatchObject({
      city: "UTC",
      region: "",
      offset: "UTC+00:00",
    });
  });

  test("the list runs from the earliest offset, once per zone", () => {
    const zones = listTimeZones(winter);
    const ids = zones.map((zone) => zone.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("Asia/Kolkata");
    expect(ids).not.toContain("Asia/Calcutta");
    const offsets = zones.map((zone) => zone.offsetMinutes);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
  });

  test("search finds a zone by city, region or offset", () => {
    const kolkata = timeZoneOption("Asia/Kolkata", winter);
    for (const query of [
      "kol",
      "Kolkata",
      "asia",
      "+5:30",
      "+05:30",
      "utc+5",
    ]) {
      expect(matchesTimeZone(kolkata, query)).toBe(true);
    }
    expect(matchesTimeZone(kolkata, "york")).toBe(false);
    const newYork = timeZoneOption("America/New_York", winter);
    expect(matchesTimeZone(newYork, "new york")).toBe(true);
    expect(matchesTimeZone(newYork, "-5")).toBe(true);
  });
});
