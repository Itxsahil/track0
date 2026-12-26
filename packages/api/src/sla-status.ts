/*
 * Where an issue stands against its SLA deadline. Kept free of database
 * imports, so the web app can work it out for issues synced by Zero.
 */

/** Warn once this share of the time is used. */
export const SLA_WARN_FRACTION = 0.75;

export const SLA_STATUSES = [
  "none",
  "on_track",
  "at_risk",
  "breached",
  "met",
  "missed",
] as const;
export type SlaStatus = (typeof SLA_STATUSES)[number];

export interface SlaInput {
  canceledAt: Date | null;
  completedAt: Date | null;
  slaDueAt: Date | null;
  slaStartedAt: Date | null;
}

/** Where an issue stands against its deadline. */
export function slaStatus(row: SlaInput, now: Date): SlaStatus {
  if (!row.slaDueAt || row.canceledAt) {
    return "none";
  }
  const due = row.slaDueAt.getTime();
  if (row.completedAt) {
    return row.completedAt.getTime() <= due ? "met" : "missed";
  }
  if (now.getTime() >= due) {
    return "breached";
  }
  const start = (row.slaStartedAt ?? row.slaDueAt).getTime();
  const warnAt = start + (due - start) * SLA_WARN_FRACTION;
  return now.getTime() >= warnAt ? "at_risk" : "on_track";
}
