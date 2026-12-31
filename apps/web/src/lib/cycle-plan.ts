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

/**
 * The first day a new cycle can start, as `YYYY-MM-DD` in local time:
 * tomorrow, as in Linear. The server refuses a start of now or earlier.
 */
export function earliestCycleDay(now = new Date()): string {
  const tomorrow = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1
  );
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
}
