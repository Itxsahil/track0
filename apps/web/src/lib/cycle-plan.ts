const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The cycles a team gets when it turns cycles on with nothing planned: the
 * first one, then `upcoming` more, back to back. Mirrors how the server
 * plans them (ensureUpcomingCycles), so the dialog can show them first.
 */
export function plannedCycles(
  firstStart: Date,
  weeks: number,
  upcoming: number
): { startsAt: Date; endsAt: Date }[] {
  return Array.from({ length: upcoming + 1 }, (_, index) => ({
    startsAt: new Date(firstStart.getTime() + index * weeks * WEEK_MS),
    endsAt: new Date(firstStart.getTime() + (index + 1) * weeks * WEEK_MS),
  }));
}
