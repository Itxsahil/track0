/*
 * Day arithmetic for the roadmap. Project dates are plain days
 * ("2027-01-04"), so everything here works in whole UTC days counted
 * from 1970-01-01; no time zone can shift a bar by a day.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type Zoom = "weeks" | "months" | "quarters";

/** Pixels per day at each zoom. */
export const PX_PER_DAY: Record<Zoom, number> = {
  weeks: 28,
  months: 8,
  quarters: 2.5,
};

export function toDay(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    return Number.NaN;
  }
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

export function fromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export const today = () => Math.floor(Date.now() / DAY_MS);

const dateOf = (day: number) => new Date(day * DAY_MS);

/** The first day of the month holding this day. */
export function monthStart(day: number): number {
  const date = dateOf(day);
  return Math.round(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / DAY_MS
  );
}

/** The first day of the month after this day's month. */
export function nextMonth(day: number): number {
  const date = dateOf(day);
  return Math.round(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / DAY_MS
  );
}

/** Monday of the week holding this day (1970-01-01 was a Thursday). */
export function weekStart(day: number): number {
  return day - ((day + 3) % 7);
}

const MONTH = new Intl.DateTimeFormat("en", {
  month: "short",
  timeZone: "UTC",
});
const MONTH_YEAR = new Intl.DateTimeFormat("en", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const SHORT = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const LONG = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export const monthLabel = (day: number) => MONTH.format(dateOf(day));
export const monthYearLabel = (day: number) => MONTH_YEAR.format(dateOf(day));
export const shortDay = (day: number) => SHORT.format(dateOf(day));
export const longDay = (day: number) => LONG.format(dateOf(day));

export function quarterLabel(day: number): string {
  const date = dateOf(day);
  return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
}

/** "8 weeks", "10 days": how long a span of days is. */
export function spanLabel(days: number): string {
  if (days >= 14 && days % 7 === 0) {
    return `${days / 7} weeks`;
  }
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** Month starts from the first day up to (not including) the last. */
export function monthsBetween(first: number, last: number): number[] {
  const months: number[] = [];
  for (let day = monthStart(first); day < last; day = nextMonth(day)) {
    months.push(day);
  }
  return months;
}
