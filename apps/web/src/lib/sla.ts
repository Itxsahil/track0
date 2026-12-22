import type { Issue } from "@/lib/types";

/*
 * The same rules as the server's services/sla.ts, so a badge moves from
 * "on track" to "at risk" to "breached" as time passes without a refetch.
 */

export type SlaStatus = Issue["slaStatus"];

const WARN_FRACTION = 0.75;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type SlaIssue = Pick<
  Issue,
  "canceledAt" | "completedAt" | "slaDueAt" | "slaStartedAt"
>;

export function slaStatusOf(issue: SlaIssue, now = Date.now()): SlaStatus {
  if (!issue.slaDueAt || issue.canceledAt) {
    return "none";
  }
  const due = new Date(issue.slaDueAt).getTime();
  if (issue.completedAt) {
    return new Date(issue.completedAt).getTime() <= due ? "met" : "missed";
  }
  if (now >= due) {
    return "breached";
  }
  const start = new Date(issue.slaStartedAt ?? issue.slaDueAt).getTime();
  return now >= start + (due - start) * WARN_FRACTION ? "at_risk" : "on_track";
}

/** "45m", "5h", "3d": short, for badges. */
export function shortDuration(ms: number): string {
  const abs = Math.abs(ms);
  if (abs < HOUR) {
    return `${Math.max(1, Math.round(abs / 60_000))}m`;
  }
  if (abs < 2 * DAY) {
    return `${Math.round(abs / HOUR)}h`;
  }
  return `${Math.round(abs / DAY)}d`;
}

export const SLA_PRIORITIES = [
  { key: "1", label: "Urgent" },
  { key: "2", label: "High" },
  { key: "3", label: "Medium" },
  { key: "4", label: "Low" },
] as const;
