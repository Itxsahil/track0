/*
 * Days in a team's time zone. A team's cycles start and end at midnight
 * there, and their dates read the same for everyone on the team, wherever
 * they are. Plain Intl, so the server and the browser share it.
 */

/** Teams made before time zones, or through the API without one. */
export const DEFAULT_TIME_ZONE = "UTC";

const DAY_MS = 24 * 60 * 60 * 1000;
const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(zone: string) {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(zone, format);
  }
  return format;
}

/** Whether this runtime knows the IANA time zone, such as "Asia/Kolkata". */
export function isTimeZone(zone: string): boolean {
  try {
    return formatFor(zone).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/** The wall-clock fields of an instant in a time zone. */
function wallClock(date: Date, zone: string) {
  const parts = new Map<string, number>();
  for (const part of formatFor(zone).formatToParts(date)) {
    if (part.type !== "literal") {
      parts.set(part.type, Number(part.value));
    }
  }
  return {
    year: parts.get("year") ?? 0,
    month: parts.get("month") ?? 1,
    day: parts.get("day") ?? 1,
    hour: parts.get("hour") ?? 0,
    minute: parts.get("minute") ?? 0,
    second: parts.get("second") ?? 0,
  };
}

/** How far the zone's clock is ahead of UTC at that instant, in ms. */
function offsetAt(date: Date, zone: string) {
  const clock = wallClock(date, zone);
  const asUtc = Date.UTC(
    clock.year,
    clock.month - 1,
    clock.day,
    clock.hour,
    clock.minute,
    clock.second
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

const pad = (part: number) => String(part).padStart(2, "0");

/** The day an instant falls on in the zone, as `YYYY-MM-DD`. */
export function dayInZone(date: Date, zone: string): string {
  const { year, month, day } = wallClock(date, zone);
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** `YYYY-MM-DD` moved by whole days. */
export function addDays(day: string, days: number): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const moved = new Date(Date.UTC(year, month - 1, date) + days * DAY_MS);
  return `${moved.getUTCFullYear()}-${pad(moved.getUTCMonth() + 1)}-${pad(moved.getUTCDate())}`;
}

/** The instant a day (`YYYY-MM-DD`) begins in the zone. */
export function midnightInZone(day: string, zone: string): Date {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const asUtc = Date.UTC(year, month - 1, date);
  // Guess with the offset at UTC midnight, then correct once with the
  // offset at the guess, which also covers a daylight-saving change.
  const guess = asUtc - offsetAt(new Date(asUtc), zone);
  return new Date(asUtc - offsetAt(new Date(guess), zone));
}

/** The next midnight in the zone after `now`: tomorrow's start there. */
export function nextMidnightInZone(now: Date, zone: string): Date {
  return midnightInZone(addDays(dayInZone(now, zone), 1), zone);
}

/**
 * The same wall-clock time `days` later in the zone: midnight stays
 * midnight when daylight saving starts or ends in between.
 */
export function addDaysInZone(date: Date, days: number, zone: string): Date {
  const naive = new Date(date.getTime() + days * DAY_MS);
  return new Date(
    naive.getTime() + offsetAt(date, zone) - offsetAt(naive, zone)
  );
}
