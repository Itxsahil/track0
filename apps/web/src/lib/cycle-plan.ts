import { addDays, addDaysInZone, dayInZone } from "@track0/api/time-zone";

import { currentZoneName } from "@/lib/time-zones";

/**
 * The cycles a team gets when it turns cycles on with nothing planned: the
 * first one, then `upcoming` more, back to back, each `weeks` long on the
 * team's clock. Mirrors how the server plans them (ensureUpcomingCycles),
 * so the dialog can show them first.
 */
export function plannedCycles(
  firstStart: Date,
  weeks: number,
  upcoming: number,
  timeZone: string
): { startsAt: Date; endsAt: Date }[] {
  return Array.from({ length: upcoming + 1 }, (_, index) => ({
    startsAt: addDaysInZone(firstStart, index * weeks * 7, timeZone),
    endsAt: addDaysInZone(firstStart, (index + 1) * weeks * 7, timeZone),
  }));
}

/**
 * The first day a new cycle can start, as `YYYY-MM-DD` in the team's time
 * zone: tomorrow there, as in Linear. The server refuses a start of now or
 * earlier.
 */
export function earliestCycleDay(timeZone: string, now = new Date()): string {
  return addDays(dayInZone(now, timeZone), 1);
}

/** The browser's time zone, under today's name, for a team made here. */
export function browserTimeZone(): string {
  return currentZoneName(Intl.DateTimeFormat().resolvedOptions().timeZone);
}
